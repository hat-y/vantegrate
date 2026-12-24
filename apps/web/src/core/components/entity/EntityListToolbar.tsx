'use client';

// ---------------------------------------------------------------------------
// EntityListToolbar.tsx — search + filter + column controls for EntityList.
//
// One dense control strip, then the applied-filter chips:
//
//   ┌──────────────────────────────────────────────────────────────┐
//   │ 🔍 Buscar en registros…        [guardado] [⚙ filtros] [≡]    │
//   │ Estado = Activo ×   Importe > 100 ×   Búsqueda “acme” ×      │
//   └──────────────────────────────────────────────────────────────┘
//
// The filter controls used to be one widget per filterable field laid out
// across the strip, which grew with the object's schema and pushed search and
// the column picker around. Filters now live behind the funnel button
// (FilterPanelTrigger) as `campo · operador · valor` rows, so the strip's
// height no longer depends on how many fields an object defines.
//
// Chips are the only always-visible statement of what is filtering the list;
// each removes its own clause, and "Limpiar todo" drops filters and search in
// one URL write.
//
// REQ-FE-URL-001 (URL is the source of truth). REQ-GEN-009 (no branching by
// objectKey).
// ---------------------------------------------------------------------------

import React, { useCallback, useMemo } from 'react';
import { useSearchParams } from 'next/navigation';
import { X } from 'lucide-react';
import type { FieldDefinition } from '@/core/types/customObjects';
import { useKeyboard } from '@/core/lib/shortcuts';
import SearchInput from '@/core/components/ui/SearchInput';
import FilterPanelTrigger from './FilterPanelTrigger';
import { useListViewState } from '@/core/hooks/useListViewState';
import { displayFieldLabel } from '@/core/lib/registry/entityLabels';
import { asListed, columnLabel, computedFilterFields } from '@/core/lib/registry/computedColumns';
import { filterWords } from '@/core/lib/filterWords';
import {
  clauseToCriterion,
  isFilterableField,
  operatorChipLabel,
} from '@/core/lib/filterOperators';

export interface EntityListToolbarProps {
  objectKey: string;
  fields: FieldDefinition[];
  /** Lookup-only fields pre-resolved server-side via getLookupOptions. */
  lookupOptions?: Record<string, Array<{ value: string; label: string }>>;
  /** Render the column-picker trigger (mounted by EntityList). Optional. */
  renderColumnTrigger?: () => React.ReactNode;
  /** Render the view-preferences indicator (mounted by EntityList). Optional. */
  renderViewIndicator?: () => React.ReactNode;
}

export interface ActiveFilterChip {
  key: string;
  label: string;
  onRemove: () => void;
}

export default function EntityListToolbar({
  objectKey,
  fields,
  lookupOptions,
  renderColumnTrigger,
  renderViewIndicator,
}: EntityListToolbarProps) {
  const keyboard = useKeyboard();
  const [state, setters] = useListViewState(objectKey);
  const address = useSearchParams();
  // A list opened from a record arrives in an order that is not the usual one: it is said.
  const fromRecord = address?.get('from') === 'related';
  const ofProduct = Boolean(address?.get('productId'));
  const counted = useMemo(
    () => computedFilterFields(objectKey, fields, ofProduct),
    [objectKey, fields, ofProduct],
  );
  const { setFilters, setQ, setSort, clearAll: clearAllUrl } = setters;

  // Stable callback identity so SearchInput's debounce useEffect doesn't
  // re-fire on every toolbar render.
  const handleSearchChange = useCallback((v: string) => setQ(v), [setQ]);

  const filterable = useMemo(
    () => [
      ...fields
        .filter(isFilterableField)
        .sort((a, b) => a.displayOrder - b.displayOrder)
        .map((f) => asListed(objectKey, f)),
      ...counted,
    ],
    [objectKey, fields, counted],
  );

  const chips = useMemo<ActiveFilterChip[]>(() => {
    const items: ActiveFilterChip[] = [];
    state.filters.forEach((clause, index) => {
      const field = filterable.find((f) => f.apiName === clause.field) ?? fields.find((f) => f.apiName === clause.field);
      const criterion = clauseToCriterion(clause, index);
      const kind = field?.kind ?? 'text';
      const fieldLabel = field ? displayFieldLabel(field) : clause.field;
      const opLabel = operatorChipLabel(kind, criterion.operator);
      const valueLabel = filterWords(field, criterion.operator, criterion.value, lookupOptions?.[clause.field]);
      items.push({
        key: `filter-${clause.field}-${clause.operator}-${index}`,
        label: valueLabel ? `${fieldLabel} ${opLabel} ${valueLabel}` : `${fieldLabel} ${opLabel}`,
        onRemove: () =>
          setFilters(
            state.filters.filter(
              (c) => !(c.field === clause.field && c.operator === clause.operator),
            ),
          ),
      });
    });
    if (state.q.trim()) {
      items.push({
        key: 'search',
        label: `Búsqueda “${state.q.trim()}”`,
        onRemove: () => setQ(''),
      });
    }
    if (fromRecord) {
      for (const key of state.sort) {
        const field = filterable.find((f) => f.apiName === key.field);
        const label = columnLabel(objectKey, key.field) ?? (field ? displayFieldLabel(field) : key.field);
        items.push({
          key: `sort-${key.field}`,
          label: `Orden: ${label}, ${key.direction === 'asc' ? 'ascendente' : 'descendente'}`,
          onRemove: () => setSort(state.sort.filter((k) => k.field !== key.field)),
        });
      }
    }
    return items;
  }, [state.filters, state.q, state.sort, fromRecord, objectKey, fields, filterable, lookupOptions, setFilters, setQ, setSort]);

  return (
    <div
      data-testid="entity-list-toolbar"
      className="flex flex-col gap-2 sm:flex-1 sm:min-w-0"
    >
      <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:gap-3">
        <div className="min-w-0 flex-1">
          <SearchInput
            value={state.q}
            onChange={() => {
              // SearchInput owns its visual state via its own debounce hook.
            }}
            onDebouncedChange={handleSearchChange}
            ariaLabel="Buscar en registros"
            placeholder={keyboard === 'none' ? 'Buscar en registros…' : 'Buscar en registros… (atajo /)'}
            testId="entity-list-search"
          />
        </div>
        <div
          className="flex shrink-0 items-center gap-1.5"
          data-testid="entity-list-toolbar-controls"
        >
          {renderViewIndicator ? <div className="shrink-0">{renderViewIndicator()}</div> : null}
          <FilterPanelTrigger
            objectKey={objectKey}
            fields={filterable}
            lookupOptions={lookupOptions}
          />
          {renderColumnTrigger ? <div className="shrink-0">{renderColumnTrigger()}</div> : null}
        </div>
      </div>

      {chips.length > 0 ? (
        <div
          className="flex flex-wrap items-center gap-2 border-t border-border-subtle pt-2"
          data-testid="entity-list-active-filters"
        >
          {chips.map((chip) => (
            <button
              key={chip.key}
              type="button"
              onClick={chip.onRemove}
              className="inline-flex min-h-11 sm:min-h-7 max-w-full items-center gap-1 rounded-md border border-border-subtle bg-surface px-2.5 py-1 text-xs font-medium text-text-main transition-colors hover:border-primary/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
              aria-label={`Quitar ${chip.label}`}
            >
              <span className="truncate">{chip.label}</span>
              <X className="h-3 w-3 shrink-0 text-text-muted" aria-hidden="true" />
            </button>
          ))}
          <button
            type="button"
            onClick={clearAllUrl}
            data-testid="entity-list-clear-filters"
            className="min-h-11 sm:min-h-7 rounded px-1 text-xs font-medium text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
          >
            Limpiar todo
          </button>
        </div>
      ) : null}
    </div>
  );
}
