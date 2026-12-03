'use client';

// ---------------------------------------------------------------------------
// RelatedListsPanel.tsx — stack of RelatedList tables for the Relacionados tab.
// ---------------------------------------------------------------------------

import type { ReactNode } from 'react';
import Link from 'next/link';
import { ArrowUpRight } from 'lucide-react';
import RelatedList from './RelatedList';
import type {
  OutboundLookupLink,
  RelatedListPayload,
} from '@/core/lib/registry/relatedLists.types';
import type { RecordEnvelope } from '@/custom/types/customObjects';

export interface RelatedListsPanelProps {
  parentRecordId: string;
  /** Parent record display name for related-create lookup prefills. */
  parentLabel?: string;
  relatedLists: RelatedListPayload[];
  /** Lookups on this record that point outward (Cliente, Producto, …). */
  outboundLinks?: OutboundLookupLink[];
  renderRowActions?: (
    payload: RelatedListPayload,
    record: RecordEnvelope,
  ) => ReactNode;
}

const LINK_FOCUS =
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 focus-visible:rounded-sm';

function OutboundLinksCard({ links }: { links: OutboundLookupLink[] }) {
  return (
    <section
      className="rounded-xl border border-border-subtle bg-surface shadow-card overflow-hidden"
      data-testid="related-outbound-links"
    >
      <div className="border-b border-border-subtle bg-surface-workspace/50 px-5 py-3">
        <h3 className="font-display text-sm font-bold text-text-main tracking-tight">
          Vínculos de este registro
        </h3>
      </div>
      <ul className="divide-y divide-border-subtle">
        {links.map((link, idx) => (
          <li
            key={`${link.fieldApiName}-${idx}`}
            className="flex items-center justify-between gap-3 px-5 py-3.5"
          >
            <span className="text-xs font-semibold uppercase tracking-wide text-text-muted shrink-0">
              {link.fieldLabel}
            </span>
            {link.href ? (
              <Link
                href={link.href}
                className={`inline-flex items-center gap-1 min-w-0 font-semibold text-sm text-primary hover:underline ${LINK_FOCUS}`}
              >
                <span className="truncate">{link.recordLabel}</span>
                <ArrowUpRight
                  className="size-3.5 shrink-0"
                  aria-hidden
                  strokeWidth={2.25}
                />
              </Link>
            ) : (
              <span className="text-sm text-text-muted italic">
                {link.recordLabel}
              </span>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

export default function RelatedListsPanel({
  parentRecordId,
  parentLabel,
  relatedLists,
  outboundLinks = [],
  renderRowActions,
}: RelatedListsPanelProps) {
  const hasOutbound = outboundLinks.length > 0;

  if (relatedLists.length === 0) {
    return (
      <div className="space-y-5" data-testid="related-lists-empty-stack">
        {hasOutbound ? <OutboundLinksCard links={outboundLinks} /> : null}
        <div
          className="rounded-xl border border-border-subtle bg-surface shadow-card px-5 py-10 text-center"
          data-testid="related-lists-empty"
        >
          <p className="font-display text-sm font-bold text-text-main tracking-tight">
            Sin listas relacionadas
          </p>
          <p className="mt-2 text-sm text-text-muted max-w-sm mx-auto leading-relaxed">
            {hasOutbound
              ? 'Ningún otro objeto apunta hacia este registro todavía. Los vínculos que salen de acá están arriba.'
              : 'Ningún otro objeto apunta hacia este registro todavía. Cuando exista un vínculo entrante, esa lista aparecerá acá.'}
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-5" data-testid="related-lists-panel">
      {hasOutbound ? <OutboundLinksCard links={outboundLinks} /> : null}
      {relatedLists.map((payload) => (
        <RelatedList
          key={payload.definition.key}
          payload={payload}
          parentRecordId={parentRecordId}
          parentLabel={parentLabel}
          renderRowActions={
            renderRowActions
              ? (record) => renderRowActions(payload, record)
              : undefined
          }
        />
      ))}
    </div>
  );
}
