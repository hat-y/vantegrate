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

import React, { useCallback, useRef, useState } from 'react';
import { Filter } from 'lucide-react';
import type { FieldDefinition } from '@/custom/types/customObjects';
import FilterPanel from './FilterPanel';
import { useListViewState } from '@/custom/hooks/useListViewState';
import {
  type FilterCriterion,
  clauseToCriterion,
  criterionToClause,
  isCriterionComplete,
} from '@/custom/lib/filterOperators';
import {
  type FilterLogicMode,
  filterLogicForUrl,
  modeFromFilterLogic,
} from '@/custom/lib/filterLogic';

export interface FilterPanelTriggerProps {
  objectKey: string;
  /** Filterable fields only, sorted by displayOrder. */
  fields: FieldDefinition[];
  lookupOptions?: Record<string, Array<{ value: string; label: string }>>;
}

export default function FilterPanelTrigger({
  objectKey,
  fields,
  lookupOptions,
}: FilterPanelTriggerProps): React.ReactElement {
  const [state, { setFilters }] = useListViewState(objectKey);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<FilterCriterion[]>([]);
  const [logicMode, setLogicMode] = useState<FilterLogicMode>('and');
  const [customLogic, setCustomLogic] = useState('AND(1,OR(2,3))');
  const [logicEditorOpen, setLogicEditorOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  const activeCount = state.filters.length;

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
    const criteria = state.filters.map((clause, index) => clauseToCriterion(clause, index));
    setDraft(criteria);
    const mode = modeFromFilterLogic(state.filterLogic, criteria.length);
    setLogicMode(mode);
    setCustomLogic(state.filterLogic?.trim() || 'AND(1,OR(2,3))');
    // Reveal the editor only when the URL already carries non-default logic
    // (same idea as Salesforce keeping Filter Logic visible after you set it).
    setLogicEditorOpen(mode !== 'and');
    setOpen(true);
  };

  /** Returns false when custom logic cannot be applied safely (keep panel open). */
  const commit = (
    criteria: FilterCriterion[],
    mode: FilterLogicMode,
    custom: string,
  ): boolean => {
    const kindByApiName = new Map(fields.map((f) => [f.apiName, f.kind]));
    const clauses = criteria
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
    setFilters(clauses, logic);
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
          'relative inline-flex h-9 items-center gap-1.5 rounded-md border px-2.5 text-xs font-semibold transition-colors',
          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40',
          activeCount > 0
            ? 'border-primary/30 bg-primary-soft text-primary'
            : 'border-border-subtle bg-surface text-text-main hover:border-border-strong',
        ].join(' ')}
      >
        <Filter className="h-4 w-4 shrink-0" aria-hidden="true" />
        <span>Filtros</span>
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
          lookupOptions={lookupOptions}
          criteria={draft}
          onChange={setDraft}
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
