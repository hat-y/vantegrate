'use client';

// ---------------------------------------------------------------------------
// EntityDetailTabs.tsx — Detalles | Relacionados tab chrome (Salesforce-like).
// ---------------------------------------------------------------------------

import { useId, type KeyboardEvent, type ReactNode } from 'react';
import { usePageState } from '@/core/lib/pageState';
import RelatedListsPanel from './RelatedListsPanel';
import type {
  OutboundLookupLink,
  RelatedListPayload,
} from '@/core/lib/registry/relatedLists.types';
import type { RecordEnvelope } from '@/core/types/customObjects';

export type EntityDetailTabId = 'details' | 'related';

export interface EntityDetailTabsProps {
  /** The fields of the record, in their card. */
  details: ReactNode;
  /** Tables of the record, each in its own card, above and under the fields. */
  lead?: ReactNode;
  after?: ReactNode;
  sidebar?: ReactNode;
  parentRecordId: string;
  parentLabel?: string;
  relatedLists: RelatedListPayload[];
  outboundLinks?: OutboundLookupLink[];
  renderRelatedRowActions?: (
    payload: RelatedListPayload,
    record: RecordEnvelope,
  ) => ReactNode;
}

const TAB_ORDER: EntityDetailTabId[] = ['details', 'related'];

export default function EntityDetailTabs({
  details,
  lead,
  after,
  sidebar,
  parentRecordId,
  parentLabel,
  relatedLists,
  outboundLinks = [],
  renderRelatedRowActions,
}: EntityDetailTabsProps) {
  const [kept, keep] = usePageState('tab');
  const tab: EntityDetailTabId = new URLSearchParams(kept).get('') === 'related' ? 'related' : 'details';
  const setTab = (next: EntityDetailTabId) => keep(new URLSearchParams(next === 'related' ? [['', next]] : []));
  const uid = useId();
  const relatedCount = relatedLists.reduce((sum, list) => {
    if (list.total != null) return sum + list.total;
    return sum + list.items.length;
  }, 0);

  const detailsTabId = `${uid}-tab-details`;
  const relatedTabId = `${uid}-tab-related`;
  const detailsPanelId = `${uid}-panel-details`;
  const relatedPanelId = `${uid}-panel-related`;

  function onTabListKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    const idx = TAB_ORDER.indexOf(tab);
    let next = -1;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
      next = (idx + 1) % TAB_ORDER.length;
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
      next = (idx - 1 + TAB_ORDER.length) % TAB_ORDER.length;
    } else if (e.key === 'Home') {
      next = 0;
    } else if (e.key === 'End') {
      next = TAB_ORDER.length - 1;
    }
    if (next < 0) return;
    e.preventDefault();
    const nextId = TAB_ORDER[next];
    setTab(nextId);
    const el = document.getElementById(
      nextId === 'details' ? detailsTabId : relatedTabId,
    );
    el?.focus();
  }

  return (
    <div data-testid="entity-detail-tabs">
      <div
        className="flex items-end gap-1 border-b border-border-subtle mb-5"
        role="tablist"
        aria-label="Detalles y relacionados"
        onKeyDown={onTabListKeyDown}
      >
        <TabButton
          id={detailsTabId}
          panelId={detailsPanelId}
          active={tab === 'details'}
          onSelect={() => setTab('details')}
          label="Detalles"
          testId="entity-tab-details"
        />
        <TabButton
          id={relatedTabId}
          panelId={relatedPanelId}
          active={tab === 'related'}
          onSelect={() => setTab('related')}
          label="Relacionados"
          testId="entity-tab-related"
          badge={relatedLists.length > 0 ? relatedCount : undefined}
          badgeLabel={
            relatedLists.length > 0
              ? `${relatedCount} registros relacionados`
              : undefined
          }
        />
      </div>

      <div
        role="tabpanel"
        id={detailsPanelId}
        aria-labelledby={detailsTabId}
        hidden={tab !== 'details'}
        data-testid="entity-panel-details"
      >
        {/* The side column waits for a screen wide enough to leave the tables their width. */}
        <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_280px] gap-5">
          <div className="min-w-0 space-y-5">
            {lead}
            <div className="rounded-xl border border-border-subtle bg-surface overflow-hidden">
              {details}
            </div>
            {after}
          </div>
          {sidebar ? (
            <div className="rounded-xl border border-border-subtle bg-surface overflow-hidden h-fit">
              {sidebar}
            </div>
          ) : null}
        </div>
      </div>

      <div
        role="tabpanel"
        id={relatedPanelId}
        aria-labelledby={relatedTabId}
        hidden={tab !== 'related'}
        data-testid="entity-panel-related"
      >
        <RelatedListsPanel
          parentRecordId={parentRecordId}
          parentLabel={parentLabel}
          relatedLists={relatedLists}
          outboundLinks={outboundLinks}
          renderRowActions={renderRelatedRowActions}
        />
      </div>
    </div>
  );
}

function TabButton({
  id,
  panelId,
  active,
  onSelect,
  label,
  badge,
  badgeLabel,
  testId,
}: {
  id: string;
  panelId: string;
  active: boolean;
  onSelect: () => void;
  label: string;
  badge?: number;
  badgeLabel?: string;
  testId: string;
}) {
  return (
    <button
      type="button"
      role="tab"
      id={id}
      aria-selected={active}
      aria-controls={panelId}
      tabIndex={active ? 0 : -1}
      data-testid={testId}
      onClick={onSelect}
      className={
        active
          ? 'relative min-h-11 px-4 py-2.5 sm:min-h-9 text-sm font-bold text-primary border-b-2 border-primary -mb-px focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 focus-visible:ring-offset-2'
          : 'relative min-h-11 px-4 py-2.5 sm:min-h-9 text-sm font-semibold text-text-muted hover:text-text-main border-b-2 border-transparent -mb-px focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 focus-visible:ring-offset-2'
      }
    >
      {label}
      {badge != null ? (
        <span
          className="ml-1.5 inline-flex min-w-[1.25rem] justify-center rounded-md bg-surface-alt px-1.5 py-0.5 text-xs font-semibold tabular-nums text-text-muted"
          aria-label={badgeLabel}
        >
          {badge}
        </span>
      ) : null}
    </button>
  );
}
