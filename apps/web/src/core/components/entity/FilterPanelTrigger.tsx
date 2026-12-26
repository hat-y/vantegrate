'use client';

// ---------------------------------------------------------------------------
// FilterPanelTrigger.tsx — funnel button + active-criteria badge that owns the
// FilterPanel's open state and its draft.
//
// The draft is re-seeded from the URL on every open, so the URL stays the
// single source of truth (REQ-FE-URL-001) while the panel can be edited
// without writing a history entry per keystroke. Closing without applying
// discards the draft.
//
// REQ-GEN-009: no per-object branching.
// ---------------------------------------------------------------------------

import React, { useCallback, useMemo, useRef, useState } from 'react';
import { Filter } from 'lucide-react';
import type { FieldDefinition } from '@/core/types/customObjects';
import FilterPanel from './FilterPanel';
import { fromCents, isCentsField, toCents } from '@/core/lib/filterWords';
import { loadFilterLookupOptions, type FilterLookupOptions } from './FilterLookup.actions';
import { useListViewState } from '@/core/hooks/useListViewState';
import {
  type FilterCriterion,
  clauseToCriterion,
  criterionToClause,
  isCriterionComplete,
} from '@/core/lib/filterOperators';
import {
  type FilterLogicMode,
  filterLogicForUrl,
  modeFromFilterLogic,
} from '@/core/lib/filterLogic';

export interface FilterPanelTriggerProps {
  objectKey: string;
  /** Filterable fields only, sorted by displayOrder. */
  fields: FieldDefinition[];
  lookupOptions?: Record<string, Array<{ value: string; label: string }>>;
}

export default function FilterPanelTrigger(props: FilterPanelTriggerProps): React.ReactElement {
  const [state, { setFilters }] = useListViewState(props.objectKey);
  return <FilterPanelButton {...props} filters={state.filters} filterLogic={state.filterLogic} onApply={setFilters} />;
}

type FilterClauses = Parameters<ReturnType<typeof useListViewState>[1]['setFilters']>[0];

export interface FilterPanelButtonProps extends FilterPanelTriggerProps {
  filters: FilterClauses;
  filterLogic?: string | null;
  onApply: (clauses: FilterClauses, logic: string | null) => void;
  allowFilterLogic?: boolean;
}

/** The funnel with its panel, over filters its owner keeps. */
export function FilterPanelButton({
  objectKey,
  fields,
  lookupOptions,
  filters,
  filterLogic = null,
  onApply,
  allowFilterLogic,
}: FilterPanelButtonProps): React.ReactElement {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<FilterCriterion[]>([]);
  const [logicMode, setLogicMode] = useState<FilterLogicMode>('and');
  const [customLogic, setCustomLogic] = useState('AND(1,OR(2,3))');
  const [logicEditorOpen, setLogicEditorOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  // Options for fields the list did not hydrate (hidden reference columns),
  // loaded on demand when the panel needs them; each field is asked once.
  const [loadedOptions, setLoadedOptions] = useState<FilterLookupOptions>({});
  const requestedRef = useRef<Set<string>>(new Set());
  const options = useMemo(
    () => ({ ...loadedOptions, ...lookupOptions }),
    [loadedOptions, lookupOptions],
  );

  const ensureOptions = useCallback(
    (apiName: string): void => {
      if (lookupOptions?.[apiName] || requestedRef.current.has(apiName)) return;
      const field = fields.find((f) => f.apiName === apiName);
      // Only references can have options (lookup, or a stale `*Id` FK stored
      // as text/number); skip the round trip for every other field.
      const maybeReference =
        field?.kind === 'lookup' ||
        ((field?.kind === 'text' || field?.kind === 'number') && apiName.endsWith('Id'));
      if (!maybeReference) return;
      requestedRef.current.add(apiName);
      void loadFilterLookupOptions({ objectKey, fieldApiName: apiName }).then(
        (loaded) => setLoadedOptions((prev) => ({ ...prev, ...loaded })),
        () => undefined,
      );
    },
    [fields, lookupOptions, objectKey],
  );

  const activeCount = filters.length;

  const closeAndRefocus = useCallback(() => {
    setOpen(false);
    triggerRef.current?.focus();
  }, []);

  const closeLogicEditor = useCallback(() => {
    setLogicMode('and');
    setCustomLogic('AND(1,OR(2,3))');
    setLogicEditorOpen(false);
  }, []);

  const openPanel = (): void => {
    // Money is kept in cents and typed in units.
    const inCents = new Set(fields.filter(isCentsField).map((f) => f.apiName));
    const criteria = filters.map((clause, index) => {
      const criterion = clauseToCriterion(clause, index);
      return inCents.has(criterion.field) ? { ...criterion, value: fromCents(criterion.value) } : criterion;
    });
    setDraft(criteria);
    for (const c of criteria) ensureOptions(c.field);
    const mode = modeFromFilterLogic(filterLogic, criteria.length);
    setLogicMode(mode);
    setCustomLogic(filterLogic?.trim() || 'AND(1,OR(2,3))');
    // Reveal the editor only when the URL already carries non-default logic
    // (same idea as Salesforce keeping Filter Logic visible after you set it).
    setLogicEditorOpen(mode !== 'and');
    // Custom logic needs two rows.
    if (criteria.length < 2) closeLogicEditor();
    setOpen(true);
  };

  /** Returns false when custom logic cannot be applied safely (keep panel open). */
  const commit = (
    criteria: FilterCriterion[],
    mode: FilterLogicMode,
    custom: string,
  ): boolean => {
    const kindByApiName = new Map(fields.map((f) => [f.apiName, f.kind]));
    const inCents = new Set(fields.filter(isCentsField).map((f) => f.apiName));
    const clauses = criteria
      .map((c) => (inCents.has(c.field) ? { ...c, value: toCents(c.value) } : c))
      .filter((c) => {
        const kind = kindByApiName.get(c.field);
        return kind ? isCriterionComplete(kind, c.operator, c.value) : false;
      })
      .map(criterionToClause);

    let logic: string | null = null;
    if (clauses.length >= 2) {
      try {
        // leafCount must match what we actually write — never silent-AND on
        // a custom expression that cited dropped incomplete rows.
        logic = filterLogicForUrl(mode, clauses.length, custom);
      } catch {
        return false;
      }
    }
    onApply(clauses, logic);
    return true;
  };

  return (
    <div className="relative inline-block">
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={
          activeCount > 0
            ? `Filtros, ${activeCount} ${activeCount === 1 ? 'condición aplicada' : 'condiciones aplicadas'}`
            : 'Filtros'
        }
        data-testid="filter-panel-trigger"
        onClick={() => (open ? closeAndRefocus() : openPanel())}
        className={[
          'relative inline-flex h-11 sm:h-9 min-w-11 justify-center items-center gap-1.5 rounded-md border px-2.5 text-xs font-semibold transition-colors',
          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40',
          activeCount > 0
            ? 'border-primary/30 bg-primary-soft text-primary'
            : 'border-border-subtle bg-surface text-text-main hover:border-border-strong',
        ].join(' ')}
      >
        <Filter className="h-4 w-4 shrink-0" aria-hidden="true" />
        <span className="max-sm:hidden">Filtros</span>
        {activeCount > 0 ? (
          <span
            data-testid="filter-panel-badge"
            aria-hidden="true"
            className="inline-flex h-4 min-w-4 items-center justify-center rounded-md bg-primary px-1 text-[10px] font-semibold leading-none text-white"
          >
            {activeCount}
          </span>
        ) : null}
      </button>

      {open ? (
        <FilterPanel
          fields={fields}
          allowFilterLogic={allowFilterLogic}
          lookupOptions={options}
          criteria={draft}
          onChange={setDraft}
          onFieldSelected={ensureOptions}
          logicMode={logicMode}
          onLogicModeChange={setLogicMode}
          customLogic={customLogic}
          onCustomLogicChange={setCustomLogic}
          logicEditorOpen={logicEditorOpen}
          onLogicEditorOpen={() => setLogicEditorOpen(true)}
          onLogicEditorClose={closeLogicEditor}
          onApply={({ criteria, logicMode: mode, customLogic: custom }) => {
            if (commit(criteria, mode, custom)) closeAndRefocus();
          }}
          onClearAll={() => {
            setDraft([]);
            closeLogicEditor();
            commit([], 'and', '');
          }}
          onClose={closeAndRefocus}
          triggerRef={triggerRef}
        />
      ) : null}
    </div>
  );
}
