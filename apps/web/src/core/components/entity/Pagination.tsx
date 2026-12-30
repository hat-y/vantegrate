// ---------------------------------------------------------------------------
// Pagination.tsx — client component for the EntityList pagination control (PR3a).
//
// The `DataTablePagination` look over links, so the control works without JavaScript
// (progressive enhancement, design D4). The PageSizeSelector is the only
// Client child — it writes the URL via useListViewState().setPageSize.
//
// Mode-aware (design D4):
//  - cursor: only Prev + Next, no page numbers. Prev disabled when
//    prevHref === null (no cursor in the URL). Next disabled when
//    nextHref === null (response.nextCursor === null).
//  - legacy: Prev + page numbers + Next. Page numbers collapse with
//    ellipsis at PAGE_NUMBERS_CAP=10. Prev disabled at page 1. Next
//    disabled at currentPage >= totalPages.
//
// REQ-FE-PAGE-001..005.
// ---------------------------------------------------------------------------

'use client';

import Link from 'next/link';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import {
  DataTableFooter,
  PAGER_BUTTON,
  pageRangeLabel,
} from '@/core/components/ui/DataTable';
import PagerFocus from './PagerFocus';
import PaginationPageSizeSelector from './PaginationPageSizeSelector';
import { Suspense, type ReactNode } from 'react';

export type PaginationMode = 'cursor' | 'legacy';

export interface PaginationProps {
  /** Stored-form apiName (REQ-CONV-001). Used to scope the hook in the child. */
  apiName: string;
  /** Either a relative URL string ("/sellium/<apiName>?page=2") or null when disabled. */
  prevHref: string | null;
  nextHref: string | null;
  /** Number of items on the current page. Cursor + legacy both carry this. */
  itemCount: number;
  /** Page size echoed from the URL. */
  pageSize: number;
  /** Legacy mode: current page (1-based) and total pages. */
  currentPage?: number;
  totalPages?: number;
  /** Page numbers to render in legacy mode (pre-computed by the parent). */
  pageNumbers?: number[];
  mode: PaginationMode;
  /** Records in the whole result, when the list knows it. In cursor mode it is said without a range. */
  total?: number;
  /** What is being counted. */
  noun?: { one: string; other: string };
  countTestId?: string;
}

const PAGE_NUMBERS_CAP = 10;

function ellipsize(numbers: number[]): Array<number | '…'> {
  // Already capped at PAGE_NUMBERS_CAP; just add ellipsis where there are
  // gaps > 1 between consecutive rendered numbers.
  const out: Array<number | '…'> = [];
  for (let i = 0; i < numbers.length; i++) {
    const n = numbers[i]!;
    if (i > 0 && n - numbers[i - 1]! > 1) {
      out.push('…');
    }
    out.push(n);
  }
  return out;
}

function pageNumberList(currentPage: number, totalPages: number): number[] {
  if (totalPages <= PAGE_NUMBERS_CAP) {
    return Array.from({ length: totalPages }, (_, i) => i + 1);
  }
  // Cap = 10. Show 5 around current + 4 anchors (1, totalPages, neighbors).
  const half = Math.floor(PAGE_NUMBERS_CAP / 2);
  let start = Math.max(2, currentPage - half);
  let end = Math.min(totalPages - 1, currentPage + half);
  // Adjust when close to the edges.
  if (currentPage - 1 < half) {
    end = PAGE_NUMBERS_CAP - 1;
  } else if (totalPages - currentPage < half) {
    start = totalPages - (PAGE_NUMBERS_CAP - 2);
  }
  const out: number[] = [1];
  for (let n = start; n <= end; n++) {
    if (n > 1 && n < totalPages) out.push(n);
  }
  if (totalPages > 1) out.push(totalPages);
  return out;
}

function buildPageHref(
  apiName: string,
  mode: PaginationMode,
  page: number,
  baseParams?: URLSearchParams,
): string {
  // The component is a leaf — it does not own URL state. The parent
  // passes pre-computed prevHref/nextHref; this helper is exported for
  // EntityList to call when rendering legacy page numbers. `baseParams`
  // are the current search params (q, sort, filters, pageSize, ...): all
  // are kept, only `page` (and `legacy`) are replaced.
  const params = new URLSearchParams(baseParams);
  params.delete('page');
  params.delete('cursor');
  params.delete('legacy');
  if (mode === 'legacy') {
    params.set('legacy', 'offset');
    if (page > 1) params.set('page', String(page));
  } else if (page > 1) {
    params.set('page', String(page));
  }
  const qs = params.toString();
  return qs ? `?${qs}` : '';
}

/**
 * Current view params, recovered from the parent-built prev/next hrefs
 * (they already carry q / sort / filters / pageSize).
 */
function paramsFromHrefs(...hrefs: Array<string | null>): URLSearchParams {
  const href = hrefs.find((h): h is string => h !== null);
  if (!href) return new URLSearchParams();
  const q = href.indexOf('?');
  return new URLSearchParams(q >= 0 ? href.slice(q + 1) : '');
}

const LINK_BUTTON = `${PAGER_BUTTON} h-11 sm:h-9`;
const PAGE_LINK =
  'inline-flex h-11 min-w-11 items-center justify-center rounded-md border px-2 font-semibold tabular-nums focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 sm:h-9 sm:min-w-9';

function renderStep(
  side: 'prev' | 'next',
  href: string | null,
  label: string,
): ReactNode {
  const content = (
    <>
      {side === 'prev' ? <ChevronLeft className="size-3.5" aria-hidden="true" /> : null}
      <span>{label}</span>
      {side === 'next' ? <ChevronRight className="size-3.5" aria-hidden="true" /> : null}
    </>
  );
  if (href === null) {
    return (
      <span
        data-testid={`pagination-${side}-disabled`}
        aria-disabled="true"
        className={LINK_BUTTON}
      >
        {content}
      </span>
    );
  }
  return (
    <Link data-testid={`pagination-${side}`} href={href} className={LINK_BUTTON}>
      {content}
    </Link>
  );
}

export default function Pagination({
  apiName,
  prevHref,
  nextHref,
  itemCount,
  pageSize,
  currentPage,
  totalPages,
  pageNumbers,
  mode,
  total,
  noun = { one: 'registro', other: 'registros' },
  countTestId = 'pagination-count',
}: PaginationProps) {
  const counted = (n: number) => (n === 1 ? noun.one : noun.other);
  // Past the first page a cursor list does not know its position: the total, never a range.
  const onePage = prevHref === null && nextHref === null;
  let countLabel: string;
  if (mode === 'cursor' && !onePage) {
    countLabel =
      total === undefined
        ? `${itemCount} en esta página`
        : `${total.toLocaleString('es-AR')} ${counted(total)}`;
  } else if (mode === 'cursor' || total === undefined) {
    countLabel = `${itemCount} ${counted(itemCount)}`;
  } else {
    countLabel = pageRangeLabel(currentPage ?? 1, pageSize, total, counted(total));
  }

  const numbers =
    mode === 'legacy' && totalPages !== undefined && totalPages > 1
      ? ellipsize(pageNumbers && pageNumbers.length > 0 ? pageNumbers : pageNumberList(currentPage ?? 1, totalPages))
      : [];

  const baseParams = paramsFromHrefs(nextHref, prevHref);

  return (
    <DataTableFooter
      data-testid="pagination"
      data-mode={mode}
      summary={
        <span className="tabular-nums" data-testid={countTestId}>
          {countLabel}
        </span>
      }
    >
      <Suspense fallback={null}>
        <PaginationPageSizeSelector objectApiName={apiName} defaultSize={pageSize} />
      </Suspense>

      <PagerFocus className="flex flex-wrap items-center gap-1.5">
        {/* Without a total the only page behind this one that can be addressed is the first. */}
        {renderStep('prev', prevHref, mode === 'cursor' ? 'Inicio' : 'Anterior')}

        {numbers.length > 0 ? (
          <ol className="flex items-center gap-1" data-testid="pagination-pages">
            {numbers.map((n, i) =>
              n === '…' ? (
                <li
                  key={`ellipsis-${i}`}
                  data-testid="pagination-ellipsis"
                  className="px-1 text-text-subtle"
                  aria-hidden="true"
                >
                  …
                </li>
              ) : (
                <li key={n}>
                  <Link
                    href={buildPageHref(apiName, mode, n, baseParams)}
                    data-testid={`pagination-page-${n}`}
                    aria-current={n === currentPage ? 'page' : undefined}
                    className={
                      n === currentPage
                        ? `${PAGE_LINK} border-primary bg-primary text-white`
                        : `${PAGE_LINK} border-border-subtle bg-surface text-text-main hover:border-primary hover:text-primary`
                    }
                  >
                    {n}
                  </Link>
                </li>
              ),
            )}
          </ol>
        ) : mode === 'legacy' ? (
          <span className="px-1.5 tabular-nums font-medium text-text-main">
            {currentPage ?? 1} / {totalPages ?? 1}
          </span>
        ) : null}

        {renderStep('next', nextHref, 'Siguiente')}
      </PagerFocus>
    </DataTableFooter>
  );
}

// Exported for EntityList to use when wiring legacy page numbers.
export { buildPageHref, pageNumberList };
