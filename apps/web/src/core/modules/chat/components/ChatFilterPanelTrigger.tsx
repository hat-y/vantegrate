'use client';

/**
 * ChatFilterPanelTrigger — FilterPanel for Chat Console (AND-only, local state).
 * Does not write EntityList URL / view preferences.
 */

import React, { useCallback, useMemo, useRef, useState } from 'react';
import { Filter } from 'lucide-react';
import FilterPanel from '@/core/components/entity/FilterPanel';
import type { ChatFolder } from '@/core/modules/chat/lib/chatClient';
import { buildConversationFilterFields } from '@/core/modules/chat/lib/conversationFilterCatalog';
import {
  type FilterCriterion,
  isCriterionComplete,
} from '@/core/lib/filterOperators';

/** The most values of one field the list route accepts. */
const MULTIPLE_CHOICE = { folderId: 50, channel: 20 };

export interface ChatFilterPanelTriggerProps {
  folders: ChatFolder[];
  criteria: FilterCriterion[];
  onApply: (next: FilterCriterion[]) => void;
}

export default function ChatFilterPanelTrigger({
  folders,
  criteria,
  onApply,
}: ChatFilterPanelTriggerProps): React.ReactElement {
  const fields = useMemo(() => buildConversationFilterFields(folders), [folders]);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<FilterCriterion[]>([]);
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  const activeCount = criteria.filter((c) => {
    const field = fields.find((f) => f.apiName === c.field);
    return field ? isCriterionComplete(field.kind, c.operator, c.value) : false;
  }).length;

  const closeAndRefocus = useCallback(() => {
    setOpen(false);
    triggerRef.current?.focus();
  }, []);

  const openPanel = (): void => {
    setDraft(criteria.map((c) => ({ ...c })));
    setOpen(true);
  };

  const commit = (next: FilterCriterion[]): void => {
    const kindByApiName = new Map(fields.map((f) => [f.apiName, f.kind]));
    const complete = next.filter((c) => {
      const kind = kindByApiName.get(c.field);
      return kind ? isCriterionComplete(kind, c.operator, c.value) : false;
    });
    onApply(complete);
  };

  return (
    <div className="relative inline-block">
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        title="Filtrar por canal, carpeta u otras condiciones"
        aria-label={
          activeCount > 0
            ? `Filtros, ${activeCount} ${activeCount === 1 ? 'condición aplicada' : 'condiciones aplicadas'}`
            : 'Más filtros: canal, carpeta y otras condiciones'
        }
        data-testid="chat-filter-panel-trigger"
        onClick={() => (open ? closeAndRefocus() : openPanel())}
        className={[
          'relative inline-flex h-9 w-9 max-md:h-11 max-md:w-11 items-center justify-center rounded-lg border transition-colors',
          activeCount > 0
            ? 'border-primary/30 bg-primary-soft text-primary'
            : 'border-border-subtle text-text-muted hover:bg-surface-alt',
        ].join(' ')}
      >
        <Filter className="h-4 w-4" aria-hidden="true" />
        {activeCount > 0 ? (
          <span className="absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-bold text-white">
            {activeCount}
          </span>
        ) : null}
      </button>

      {open ? (
        <FilterPanel
          fields={fields}
          multipleChoice={MULTIPLE_CHOICE}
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
          align="start"
          emptyMessage="Sin filtros. Probá Prioridad en la barra, o agregá canal, carpeta u otras condiciones."
        />
      ) : null}
    </div>
  );
}
