import type { ReactNode } from 'react';
import Link from 'next/link';
import { ArrowRight, type LucideIcon } from 'lucide-react';

export type MetricTone = 'primary' | 'ok' | 'warn' | 'bad' | 'info';

const TONE: Record<MetricTone, string> = {
  primary: 'bg-primary-soft text-primary',
  ok: 'bg-status-success-soft text-status-success',
  warn: 'bg-status-warning-soft text-status-warning',
  bad: 'bg-status-danger-soft text-status-danger',
  info: 'bg-status-info-soft text-status-info',
};

export interface MetricCardProps {
  label: string;
  /** `null`: the number is not known. */
  value: ReactNode | null;
  hint?: string;
  icon: LucideIcon;
  tone?: MetricTone;
  /** Nothing to attend to: muted number and icon. */
  quiet?: boolean;
  /** The whole card is the link. */
  href?: string;
  /** Text of the link's call to action. */
  action?: string;
  testId?: string;
}

const CARD =
  '@container flex h-full min-w-0 flex-col gap-2 rounded-xl border border-border-subtle bg-surface p-3 shadow-card sm:p-5';

export default function MetricCard({
  label,
  value,
  hint,
  icon: Icon,
  tone = 'primary',
  quiet = false,
  href,
  action,
  testId,
}: MetricCardProps) {
  const body = (
    <>
      <div className="flex min-h-10 items-start justify-between gap-2">
        <span className="min-w-0 text-sm font-medium text-text-muted">{label}</span>
        <span
          aria-hidden="true"
          className={`grid size-8 flex-none place-items-center rounded-lg ${quiet ? 'bg-surface-alt text-text-muted' : TONE[tone]}`}
        >
          <Icon className="size-4" />
        </span>
      </div>
      <span
        data-testid={testId}
        className={`font-display text-2xl font-bold leading-9 tabular-nums [overflow-wrap:anywhere] @[12rem]:text-3xl ${quiet ? 'text-text-muted' : 'text-text-main'}`}
      >
        {value ?? '—'}
      </span>
      {hint ? <span className="text-xs leading-4 text-text-muted">{hint}</span> : null}
      {action ? (
        <span className="mt-auto inline-flex items-center gap-1 text-xs font-semibold text-primary group-hover:underline">
          {action}
          <ArrowRight className="size-3" aria-hidden="true" />
        </span>
      ) : null}
    </>
  );

  return href ? (
    <Link
      href={href}
      className={`group ${CARD} transition-colors hover:border-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary`}
    >
      {body}
    </Link>
  ) : (
    <article aria-label={label} className={CARD}>
      {body}
    </article>
  );
}
