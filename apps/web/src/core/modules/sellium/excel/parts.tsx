'use client';

import { useEffect, useRef, type ReactNode } from 'react';

export const BUTTON =
  'inline-flex min-h-11 items-center justify-center gap-2 rounded-md border border-border-subtle bg-surface px-4 text-sm font-semibold text-text-main hover:border-primary/40 hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 disabled:opacity-50 sm:min-h-9';
export const PRIMARY =
  'inline-flex min-h-11 items-center justify-center gap-2 rounded-md bg-primary px-4 text-sm font-semibold text-white hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 focus-visible:ring-offset-2 disabled:opacity-50 sm:min-h-9';
export const INPUT =
  'h-11 w-full rounded-md border border-[var(--color-border-field)] bg-surface px-3 text-base text-text-main focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 sm:h-9';
export const CARD = 'rounded-xl border border-border-subtle bg-surface p-4 shadow-card';

/** A heading that takes the focus when its screen appears, so a keyboard follows the steps. */
export function Heading({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLHeadingElement>(null);
  useEffect(() => ref.current?.focus(), []);
  return (
    <h2 ref={ref} tabIndex={-1} className="font-display text-xl font-semibold text-text-main focus:outline-none">
      {children}
    </h2>
  );
}

/** What went wrong and what to do next. */
export function Notice({ title, detail, children }: { title: string; detail?: string; children?: ReactNode }) {
  return (
    <div role="alert" className={`${CARD} space-y-3 border-l-4 border-l-status-danger`}>
      <p className="max-w-[65ch] text-base font-semibold text-text-main">{title}</p>
      {detail ? <p className="max-w-[65ch] text-sm text-text-muted">{detail}</p> : null}
      {children ? <div className="flex flex-wrap gap-2">{children}</div> : null}
    </div>
  );
}

export function Working({ title, detail }: { title: string; detail?: string }) {
  return (
    <div role="status" className={`${CARD} flex items-start gap-3`}>
      <span
        aria-hidden="true"
        className="mt-1 size-4 shrink-0 animate-spin rounded-full border-2 border-primary border-t-transparent motion-reduce:animate-none"
      />
      <div className="space-y-1">
        <p className="text-base font-semibold text-text-main">{title}</p>
        {detail ? <p className="max-w-[65ch] text-sm text-text-muted">{detail}</p> : null}
      </div>
    </div>
  );
}
