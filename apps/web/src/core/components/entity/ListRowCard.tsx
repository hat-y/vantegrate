/** A row of a list of records on the phone: name, status, actions and a few fields. */

import type { ReactNode } from 'react';

export interface ListRowCardProps {
  /** Before the name (the selection box). */
  lead?: ReactNode;
  name: ReactNode;
  status?: { content: ReactNode; empty?: boolean };
  actions?: ReactNode;
  fields: ReadonlyArray<{ key: string; label: string; content: ReactNode }>;
}

export default function ListRowCard({ lead, name, status, actions, fields }: ListRowCardProps) {
  return (
    <div className="space-y-1">
      <div className="flex items-center gap-1">
        {lead}
        <div className="min-w-0 flex-1 text-sm font-semibold text-text-main [&_a]:flex [&_a]:min-h-11 [&_a]:max-w-full [&_a]:items-center [&_a]:whitespace-normal [&_a]:break-words [&_a>span]:max-w-full [&_a>span]:whitespace-normal">
          {name}
        </div>
        {status && !status.empty ? <div className="shrink-0">{status.content}</div> : null}
        {actions ? <div className="shrink-0">{actions}</div> : null}
      </div>
      {fields.length > 0 ? (
        <dl className="space-y-1">
          {fields.map((field) => (
            <div key={field.key} className="flex items-baseline justify-between gap-3">
              <dt className="shrink-0 text-xs font-semibold uppercase tracking-wide text-text-muted">{field.label}</dt>
              <dd className="min-w-0 text-right text-sm tabular-nums text-text-main [&>div]:overflow-visible [&_a]:-my-3 [&_a]:min-h-11">
                {field.content}
              </dd>
            </div>
          ))}
        </dl>
      ) : null}
    </div>
  );
}
