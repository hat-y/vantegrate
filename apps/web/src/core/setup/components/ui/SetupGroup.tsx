'use client';

import React from 'react';
import Link from 'next/link';
import { ChevronRight } from 'lucide-react';

/** A titled box of rows. */
export function SetupGroup({
  id,
  title,
  hint,
  children,
}: {
  id: string;
  title: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <section aria-labelledby={`h-${id}`} className="space-y-3">
      <div>
        <h2 id={`h-${id}`} className="font-display text-base font-semibold text-primary">
          {title}
        </h2>
        {hint ? <p className="mt-1 max-w-[56ch] text-sm text-text-muted">{hint}</p> : null}
      </div>
      <div
        data-setup-box=""
        className="divide-y divide-border-subtle rounded-xl border border-border-subtle bg-surface px-4 sm:px-5"
      >
        {children}
      </div>
    </section>
  );
}

const ROW = 'flex min-h-[52px] w-full flex-wrap items-center justify-between gap-x-3 py-2 text-left text-sm';
const ACTIONABLE =
  'focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary hover:text-primary';

/** A setting: its name, its value and, when it opens something, a chevron. */
export function SetupValueRow({
  label,
  children,
  href,
  ariaLabel,
  onClick,
}: {
  label: string;
  children: React.ReactNode;
  href?: string;
  ariaLabel?: string;
  onClick?: () => void;
}) {
  const body = (
    <>
      <span className="shrink-0 text-text-main">{label}</span>
      <span className="ml-auto flex min-w-0 items-center justify-end gap-2 text-right text-text-muted [overflow-wrap:anywhere]">
        {children}
        {href || onClick ? <ChevronRight className="size-4 shrink-0" aria-hidden="true" /> : null}
      </span>
    </>
  );
  if (href) {
    return (
      <Link href={href} aria-label={ariaLabel} className={`${ROW} ${ACTIONABLE}`}>
        {body}
      </Link>
    );
  }
  if (onClick) {
    return (
      <button type="button" onClick={onClick} className={`${ROW} ${ACTIONABLE}`}>
        {body}
      </button>
    );
  }
  return <div className={ROW}>{body}</div>;
}
