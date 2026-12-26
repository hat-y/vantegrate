'use client';

/**
 * Arconte screens keep the view in the URL (period, origin, search, status, tab).
 * A reload reads the same params. Setters write with `router.replace` and leave
 * the other params in place.
 */

import { useCallback } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';

const INBOX_DAYS = new Set([0, 30, 60, 90, 365]);
const INSIGHT_DAYS = new Set(['0', '30', '60', '90', '365']);

export function useUrlPatch() {
  const sp = useSearchParams();
  const router = useRouter();
  const pathname = usePathname() || '';

  const replace = useCallback(
    (mutate: (params: URLSearchParams) => void) => {
      const next = new URLSearchParams(sp.toString());
      mutate(next);
      const qs = next.toString();
      const href = qs ? `${pathname}?${qs}` : pathname;
      const current = sp.toString();
      const currentHref = current ? `${pathname}?${current}` : pathname;
      if (href === currentHref) return;
      router.replace(href, { scroll: false });
    },
    [pathname, router, sp],
  );

  return { sp, replace };
}

/** Inbox period chosen by the person. Missing or unknown means "use the tenant default". */
export function inboxDays(raw: string | null): number | null {
  if (!raw) return null;
  const n = Number(raw);
  return INBOX_DAYS.has(n) ? n : null;
}

/** Insights period. `0` is "Todo" (the request uses 365). Missing means 30 days. */
export function readInsightDays(raw: string | null): number {
  if (raw !== null && INSIGHT_DAYS.has(raw)) return Number(raw);
  return 30;
}

export function oneOf<T extends string>(raw: string | null, allowed: readonly T[]): T | null {
  return raw !== null && (allowed as readonly string[]).includes(raw) ? (raw as T) : null;
}

export function dateParam(raw: string | null): string {
  return raw !== null && /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : '';
}
