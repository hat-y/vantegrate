'use client';

import React from 'react';
import Link from 'next/link';
import type { SetupItem, SetupSection } from '../types';

export interface SetupItemRowProps {
  section: SetupSection;
  item: SetupItem;
}

/**
 * One item row inside the Setup detail panel.
 * List row (not nested card) so Home stays flat Operate chrome.
 */
export function SetupItemRow({ section, item }: SetupItemRowProps) {
  const href = item.HREF ?? `/setup/${section.ID}/${item.ID}`;
  const isPending = Boolean(item.BADGE);

  return (
    <Link
      href={href}
      className={[
        'group flex items-start justify-between gap-3 px-3 py-3.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary/40',
        isPending
          ? 'text-text-muted hover:bg-black/[0.03]'
          : 'hover:bg-black/[0.03]',
      ].join(' ')}
    >
      <div className="min-w-0">
        <h3
          className={[
            'text-sm font-semibold transition-colors',
            isPending
              ? 'text-text-muted'
              : 'text-text-main group-hover:text-primary',
          ].join(' ')}
        >
          {item.LABEL}
        </h3>
        <p className="mt-1 text-xs leading-relaxed text-text-muted">
          {item.DESCRIPTION}
        </p>
      </div>
      <div className="flex flex-shrink-0 items-center gap-2 pt-0.5">
        {item.BADGE ? (
          <span className="rounded-sm bg-surface-alt px-1.5 py-0.5 text-[11px] font-semibold text-text-muted">
            {item.BADGE}
          </span>
        ) : null}
        <svg
          className={[
            'h-4 w-4 transition-all',
            isPending
              ? 'text-text-muted/60'
              : 'text-text-muted group-hover:translate-x-0.5 group-hover:text-primary',
          ].join(' ')}
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth={2}
          aria-hidden="true"
        >
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            d="M9 5l7 7-7 7"
          />
        </svg>
      </div>
    </Link>
  );
}
