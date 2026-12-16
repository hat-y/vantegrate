'use client';

/**
 * ArconteFilterPanelTrigger — reuses the shared `FilterPanel` (`core/components/entity/FilterPanel`)
 * for Arconte Mesa de entrada (AND-only criteria synced to URL/backend query params).
 */

import React, { useCallback, useMemo, useRef, useState } from 'react';
import { Filter } from 'lucide-react';
import FilterPanel from '@/core/components/entity/FilterPanel';
import { type FilterCriterion, isCriterionComplete } from '@/core/lib/filterOperators';
import {
  buildArconteFilterFields,
  criteriaToFilters,
  filtersToCriteria,
  type ArconteServerFilters,
} from '../lib/arconteFilterCatalog';
import { Btn } from './ui';

export interface ArconteFilterPanelTriggerProps {
  filters: ArconteServerFilters;
  sourceCounts?: Record<string, number>;
  onApply: (next: ArconteServerFilters) => void;
}

export default function ArconteFilterPanelTrigger({
  filters,
  sourceCounts,
  onApply,
}: ArconteFilterPanelTriggerProps): React.ReactElement {
  const fields = useMemo(() => buildArconteFilterFields(sourceCounts), [sourceCounts]);
  const currentCriteria = useMemo(() => filtersToCriteria(filters), [filters]);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<FilterCriterion[]>([]);
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  const activeCount = currentCriteria.filter((c) => {
    const f = fields.find((field) => field.apiName === c.field);
    return f ? isCriterionComplete(f.kind, c.operator, c.value) : false;
  }).length;

  const closeAndRefocus = useCallback(() => {
    setOpen(false);
    triggerRef.current?.focus();
  }, []);

  const openPanel = () => {
    setDraft(currentCriteria.map((c) => ({ ...c })));
    setOpen(true);
  };

  const commit = (next: FilterCriterion[]) => {
    const kindByApiName = new Map(fields.map((f) => [f.apiName, f.kind]));
    const complete = next.filter((c) => {
      const kind = kindByApiName.get(c.field);
      return kind ? isCriterionComplete(kind, c.operator, c.value) : false;
    });
    onApply(criteriaToFilters(complete));
  };

  return (
    <div className="relative inline-block">
      <Btn
        ref={triggerRef}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={activeCount > 0 ? `Filtros (${activeCount})` : 'Filtros'}
        data-testid="arconte-filter-panel-trigger"
        className={[
          '!px-3 !text-xs',
          activeCount > 0 ? '!border-primary/40 !bg-primary-soft !text-primary' : '',
        ]
          .filter(Boolean)
          .join(' ')}
        onClick={() => (open ? closeAndRefocus() : openPanel())}
      >
        <Filter className="size-4" aria-hidden="true" />
        <span>Filtros</span>
        {activeCount > 0 ? (
          <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-bold text-surface tabular-nums">
            {activeCount}
          </span>
        ) : null}
      </Btn>

      {open ? (
        <FilterPanel
          fields={fields}
          criteria={draft}
          onChange={setDraft}
          logicMode="and"
          onLogicModeChange={() => {}}
          customLogic=""
          onCustomLogicChange={() => {}}
          logicEditorOpen={false}
          onLogicEditorOpen={() => {}}
          onLogicEditorClose={() => {}}
          allowFilterLogic={false}
          onApply={({ criteria: next }) => {
            commit(next);
            closeAndRefocus();
          }}
          onClearAll={() => {
            commit([]);
            closeAndRefocus();
          }}
          onClose={closeAndRefocus}
          triggerRef={triggerRef}
          align="end"
          emptyMessage="Sin filtros activos. Agregá condiciones por período, origen, tipo, proveedor, total o fecha."
        />
      ) : null}
    </div>
  );
}
