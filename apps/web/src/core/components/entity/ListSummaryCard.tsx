/** One record of a list on a phone: see `core/lib/registry/listCard`. */

import { Fragment, type ReactNode } from 'react';
import Link from 'next/link';
import StatusBadge from '@/core/components/ui/StatusBadge';
import type { CardSummary } from '@/core/lib/registry/listCard';

export interface ListCardData extends CardSummary {
  href: string;
  name: string;
  nameClass: string;
}

export default function ListSummaryCard({
  card,
  lead,
  actions,
  lines,
}: {
  card: ListCardData;
  lead?: ReactNode;
  actions?: ReactNode;
  /** The columns the person chose that the summary does not say. */
  lines: ReadonlyArray<{ key: string; label: string; content: ReactNode }>;
}) {
  return (
    <div className="flex min-h-11 items-start gap-1" data-testid="list-card">
      {lead}
      <div className="min-w-0 flex-1 leading-5">
        {/* The whole summary opens the record. */}
        <div className="relative flow-root min-h-9">
          {card.figure || card.notes.length > 0 ? (
            <div className="float-right ml-2 text-right text-sm">
              {card.figure ? (
                <span className="block font-bold tabular-nums text-text-main" data-testid="list-card-figure">
                  {card.figure}
                </span>
              ) : null}
              {card.notes.length > 0 ? (
                <span className="flex flex-col items-end" data-testid="list-card-note">
                  {card.notes.map((note) =>
                    note.badge ? (
                      <StatusBadge key={note.text} status={note.badge}>
                        {note.text}
                      </StatusBadge>
                    ) : (
                      <span
                        key={note.text}
                        className={`font-semibold ${note.tone === 'danger' ? 'text-status-danger' : 'text-status-warning'}`}
                      >
                        {note.text}
                      </span>
                    ),
                  )}
                </span>
              ) : null}
            </div>
          ) : null}
          <Link
            href={card.href}
            className={`break-words text-sm leading-5 text-primary before:absolute before:inset-0 ${card.nameClass}`}
          >
            {card.name}
          </Link>
          {card.meta.length > 0 ? (
            <p className="break-words text-sm text-text-muted" data-testid="list-card-meta">
              {card.meta.map((part, i) => {
                // An address breaks after the «@» before anywhere else.
                const at = part.indexOf('@') + 1;
                return (
                  <Fragment key={part}>
                    {i > 0 ? ' · ' : null}
                    {at > 0 ? part.slice(0, at) : part}
                    {at > 0 ? (
                      <>
                        <wbr />
                        {part.slice(at)}
                      </>
                    ) : null}
                  </Fragment>
                );
              })}
            </p>
          ) : null}
        </div>
        {lines.length > 0 ? (
          <dl className="mt-1 space-y-1">
            {lines.map((line) => (
              <div key={line.key} className="flex items-baseline justify-between gap-3">
                <dt className="shrink-0 text-xs font-semibold uppercase tracking-wide text-text-muted">{line.label}</dt>
                <dd className="min-w-0 text-right text-sm tabular-nums text-text-main [&>div]:overflow-visible [&_a]:-my-3 [&_a]:min-h-11">
                  {line.content}
                </dd>
              </div>
            ))}
          </dl>
        ) : null}
      </div>
      {actions ? <div className="shrink-0">{actions}</div> : null}
    </div>
  );
}
