// ---------------------------------------------------------------------------
// SortableHeader.tsx — client component that renders a clickable <th> for a
// sortable column (PR3a).
//
// Behavior (design #747 §6.1, D7):
//  - Click: cycles asc → desc → none on the active column. Plain click on a
//    different column replaces the sort with asc on the new column.
//  - Shift+click: appends (or cycles) a key in the multi-key sort. Only one
//    arrow renders per column (single-key UI; the URL format supports
//    multi-key but the visual indicator is single).
//  - The URL is the source of truth (REQ-FE-URL-001). `useListViewState`
//    reads `?sort=` and writes via `router.replace()` (NEVER `router.push()`,
//    OQ-3).
//  - REQ-GEN-009: NO branching by `objectKey`. The component receives the
//    field as a prop and renders based solely on field + URL state.
//
// SSR resilience: `useSearchParams()` suspends during the first render in
// Next.js 16 until route search params are known. We DO NOT depend on any
// outer Suspense boundary for header visibility — instead we wrap our own
// <th> in an internal Suspense whose fallback is a structurally identical
// neutral <th>. The header row never goes empty, never produces a flash to
// null, and never causes a `<th>`-inside-`<div>` hydration mismatch. The
// interactive sort affordance arrives on hydration, while the label and
// the column structure stay put from the first paint.
//
// REQ-FE-SORT-001, REQ-FE-SORT-002, REQ-FE-SORT-003, REQ-FE-SORT-004.
// ---------------------------------------------------------------------------

'use client';

import { Suspense, useState } from 'react';
import { ArrowDown, ArrowUp, ArrowUpDown } from 'lucide-react';
import { useListViewState } from '@/core/lib/registry/useListViewState';

export interface SortableHeaderProps {
  /** Stored-form apiName (REQ-CONV-001). */
  fieldApiName: string;
  /** Visible label. Pure chrome — never read from objectKey. */
  label: string;
  /** Stable id (used as React key + aria-controls). */
  fieldId: string;
  /**
   * Stored-form apiName of the owning object. Used only to scope the hook's
   * internal state; the component does NOT branch on it (REQ-GEN-009).
   */
  objectApiName: string;
  /** Classes of the `<th>`, given by the table that hosts it. */
  className?: string;
}

const TH_CLASS = 'px-4 py-3 font-semibold';

/**
 * Neutral header fallback rendered whenever `useSearchParams()` suspends.
 * It MUST mirror the outer <th>'s tag, attributes, and className so the DOM
 * tree stays valid (no `<th>` nested in a `<div>`) and the column count is
 * preserved across the suspension boundary. The button is intentionally
 * absent — the click affordance lands on hydration.
 */
function SortableHeaderSkeleton({ label, className }: { label: string; className: string }) {
  return (
    <th aria-sort="none" className={className} scope="col">
      <span
        className="inline-flex items-center gap-1"
        data-testid="sortable-header-skeleton"
        aria-hidden={false}
      >
        <span>{label}</span>
        <ArrowUpDown className="h-3.5 w-3.5 opacity-50" aria-hidden="true" />
      </span>
    </th>
  );
}

/**
 * Inner component that reads the search-param state and renders the
 * interactive <th>. This is what actually suspends during SSR pre-hydration;
 * the outer `SortableHeader` wraps it with a `<Suspense>` so the header row
 * never disappears while React resolves `useSearchParams()`.
 *
 * Multi-key visual contract: every column that participates in the sort chain
 * renders an indicator node carrying the column direction. The LAST key gets
 * the primary visual (full ArrowUp/ArrowDown icon, same as before); earlier
 * keys get a muted "in-chain" pill so the operator can read the full chain
 * at a glance. This matches the Salesforce-style generic listing: sort
 * behaviour is uniform across every column and every object.
 */
function SortableHeaderInteractive({
  fieldApiName,
  label,
  fieldId,
  objectApiName,
  className = TH_CLASS,
}: SortableHeaderProps) {
  const [state, setters] = useListViewState(objectApiName);
  const dir = state.sort.find((s) => s.field === fieldApiName)?.direction ?? null;

  // While a sort click is in flight (cycleSort -> router.replace), show a
  // pending visual so the click doesn't look unresponsive on slow networks.
  // The flag self-clears after a microtask — the next RSC render is
  // usually already happening by then via `router.refresh()`.
  const [pending, setPending] = useState(false);

  // True when this column is the LAST key in a multi-key sort, OR the only
  // key when sort has length 1. Drives whether we show the primary directional
  // icon vs the muted in-chain pill.
  const isLastKey = state.sort.length === 0
    ? false
    : state.sort[state.sort.length - 1]!.field === fieldApiName;
  // True when this column is part of the sort chain at all (any position).
  const isInChain = dir !== null;

  const ariaSort = dir === 'asc' ? 'ascending' : dir === 'desc' ? 'descending' : 'none';
  const Icon = !isInChain
    ? ArrowUpDown
    : isLastKey
      ? (dir === 'asc' ? ArrowUp : ArrowDown)
      : ArrowUpDown;

  const handleClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    setPending(true);
    setters.cycleSort(fieldApiName, e.shiftKey);
    // Self-clear after the next microtask. The router.refresh that follows
    // cycleSort brings the next render; the flag briefly visible during
    // the in-flight window is the whole point.
    Promise.resolve().then(() => setPending(false));
  };

  return (
    <th
      aria-sort={ariaSort}
      aria-busy={pending ? 'true' : 'false'}
      className={className}
      scope="col"
    >
      <button
        type="button"
        data-testid={`sortable-header-${fieldId}`}
        data-pending={pending ? 'true' : 'false'}
        onClick={handleClick}
        className={[
          'inline-flex max-w-full items-center gap-1 rounded px-1 -mx-1 min-h-9 -my-2.5 uppercase tracking-wider transition-colors hover:bg-border-subtle/70 hover:text-text-main focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40',
          isInChain ? 'text-primary' : '',
        ].join(' ')}
      >
        <span className="truncate">{label}</span>
        {isInChain && isLastKey ? (
          <Icon
            className="h-3.5 w-3.5"
            aria-hidden="true"
            data-testid="sort-indicator-primary"
          />
        ) : null}
        {isInChain && !isLastKey ? (
          <span
            data-testid={`sort-indicator-${fieldId}`}
            data-testid-chain="in-chain"
            className="inline-flex items-center gap-0.5 text-text-muted"
            aria-hidden="true"
          >
            <Icon className="h-3 w-3 opacity-60" />
            <span className="text-[10px] font-medium tabular-nums">
              {state.sort.findIndex((s) => s.field === fieldApiName) + 1}
            </span>
          </span>
        ) : null}
        {!isInChain ? (
          <Icon className="h-3.5 w-3.5 opacity-50" aria-hidden="true" />
        ) : null}
      </button>
    </th>
  );
}

export default function SortableHeader(props: SortableHeaderProps) {
  return (
    <Suspense
      fallback={
        <SortableHeaderSkeleton label={props.label} className={props.className ?? TH_CLASS} />
      }
    >
      <SortableHeaderInteractive {...props} />
    </Suspense>
  );
}
