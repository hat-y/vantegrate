'use client';

import React from 'react';
import Link from 'next/link';
import type { SetupQuickFindHit } from '../quickFind';

/** The settings a search found, or what to do when it found none. */
export function SetupSearchResults({
  query,
  hits,
  onClear,
  onNavigate,
}: {
  query: string;
  hits: readonly SetupQuickFindHit[];
  onClear: () => void;
  onNavigate?: () => void;
}) {
  if (hits.length === 0) {
    return (
      <p
        role="status"
        className="rounded-lg border border-dashed border-border-subtle bg-background p-3 text-sm text-text-muted"
      >
        No hay elementos que coincidan con «{query}». Probá otro término o{' '}
        <button
          type="button"
          onClick={onClear}
          className="min-h-6 font-semibold text-primary underline-offset-2 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
        >
          limpiá la búsqueda
        </button>
        .
      </p>
    );
  }
  return (
    <ul
      aria-label="Ajustes"
      className="divide-y divide-border-subtle rounded-xl border border-border-subtle bg-surface"
    >
      {hits.map((hit) => (
        <li key={hit.href}>
          <Link
            href={hit.href}
            onClick={onNavigate}
            className="flex min-h-11 flex-col justify-center px-4 py-2 hover:bg-surface-workspace/60 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary"
          >
            <span className="text-sm text-text-main">{hit.label}</span>
            <span className="text-xs text-text-muted">{hit.area}</span>
          </Link>
        </li>
      ))}
    </ul>
  );
}
