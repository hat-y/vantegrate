import type { ReactNode } from 'react';
import Link from 'next/link';
import type { RecordIconName } from '@/core/lib/registry/recordLayouts';
import RecordIcon from './RecordIcon';

export interface RecordHeaderKey {
  id: string;
  label: string;
  value: ReactNode;
}

export interface RecordHeaderProps {
  /** The list the record belongs to. */
  list: { href: string; label: string };
  icon: RecordIconName;
  typeLabel: string;
  name: string;
  /** Under the name. */
  details?: ReactNode;
  actions?: ReactNode;
  keys: RecordHeaderKey[];
  path?: ReactNode;
  testId?: string;
}

/**
 * The header of every record page: breadcrumbs, then icon, type, name and actions, the key fields
 * and the status path, each in its own band.
 */
export default function RecordHeader({
  list,
  icon,
  typeLabel,
  name,
  details,
  actions,
  keys,
  path,
  testId,
}: RecordHeaderProps) {
  return (
    <div className="space-y-3" data-testid={testId}>
      <nav aria-label="Migas de pan" className="text-sm leading-5 text-text-muted">
        <Link
          href={list.href}
          className="inline-flex min-h-11 items-center font-medium hover:text-primary hover:underline sm:min-h-0"
        >
          {list.label}
        </Link>
        <span aria-hidden="true"> / </span>
        <span aria-current="page" className="break-words text-text-main">
          {name}
        </span>
      </nav>

      <header className="@container overflow-hidden rounded-xl border border-border-subtle bg-surface shadow-card">
        <div className="flex flex-wrap items-center gap-3 bg-surface-workspace/40 px-4 py-4 sm:px-5">
          <RecordIcon name={icon} />
          <div className="min-w-0 flex-1 basis-48">
            <span className="block text-xs leading-4 text-text-muted">{typeLabel}</span>
            <h1 className="break-words font-display text-2xl font-bold leading-8 tracking-tight text-text-main">
              {name}
            </h1>
            {details}
          </div>
          {actions ? (
            <div className="flex flex-wrap items-center gap-2 @max-[639px]:w-full @min-[640px]:justify-end">
              {actions}
            </div>
          ) : null}
        </div>

        {keys.length > 0 ? (
          <dl
            className="grid grid-cols-2 gap-3 border-t border-border-subtle px-4 py-3 sm:px-5 @min-[640px]:grid-cols-3 @min-[640px]:gap-4 @min-[900px]:grid-cols-5"
            data-testid="record-keys"
          >
            {keys.map((key) => (
              <div key={key.id} className="min-w-0">
                <dt className="text-xs leading-4 text-text-muted">{key.label}</dt>
                <dd className="break-words text-sm font-semibold leading-5 text-text-main">
                  {key.value}
                </dd>
              </div>
            ))}
          </dl>
        ) : null}

        {path ? <div className="border-t border-border-subtle px-4 py-3 sm:px-5">{path}</div> : null}
      </header>
    </div>
  );
}
