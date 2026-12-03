import React from 'react';

// ---------------------------------------------------------------------------
// EntityListSkeleton — first-paint placeholder for `EntityList` while RSC fans
// out schema + records + view preferences + labels in parallel.
//
// Design contract:
//   - Faithful to a real listing table: header row with 5 cell placeholders
//     (Name + 3 fields + Acciones), then 3 row placeholders. This matches the
//     visual density the user is going to see on first paint, so the
//     transition from skeleton → real table is not a layout jolt.
//   - Lightweight: minimises the number of DOM nodes and animations, so the
//     browser can paint the skeleton quickly without blocking input.
//   - The `data-testid` hooks keep the contract enforceable from tests
//     (`EntityListSkeleton.test.tsx`).
// ---------------------------------------------------------------------------

const HEADER_CELLS = 5;
const ROW_COUNT = 3;

/** Skeleton for entity list routes while RSC loads. */
export default function EntityListSkeleton() {
  return (
    <div
      className="space-y-5 animate-pulse"
      data-testid="entity-list-skeleton"
      aria-busy="true"
      aria-label="Cargando listado"
    >
      <div>
        <div className="h-8 w-48 rounded bg-surface-alt" />
        <div className="mt-2 h-4 w-24 rounded bg-surface-alt" />
      </div>
      <div className="rounded-xl border border-border-subtle bg-surface shadow-card overflow-hidden">
        {/* Toolbar placeholder — keeps the visual chrome identical to the real surface. */}
        <div className="bg-surface-workspace px-4 py-3.5 flex gap-3 border-b border-border-subtle">
          <div className="h-9 w-28 rounded-md bg-surface-alt" />
          <div className="h-9 flex-1 max-w-md rounded-md bg-surface-alt" />
          <div className="h-9 w-24 rounded-md bg-surface-alt ml-auto" />
        </div>
        {/* Anchor row: header cells so the eye reads "table" before rows arrive. */}
        <div
          className="grid grid-cols-5 gap-4 border-b border-border-subtle px-4 py-3"
          data-testid="entity-list-header-row-skeleton"
          aria-hidden="true"
        >
          {Array.from({ length: HEADER_CELLS }, (_, i) => (
            <div
              key={`h-${i}`}
              data-testid="entity-list-header-cell-skeleton"
              className="h-4 rounded bg-surface-alt"
            />
          ))}
        </div>
        {/* Row placeholders: 3 (a representative first-page density, not 5+). */}
        <div className="p-4 space-y-3">
          {Array.from({ length: ROW_COUNT }, (_, i) => (
            <div
              key={`r-${i}`}
              data-testid="entity-list-row-skeleton"
              className="h-10 rounded bg-surface-alt/80"
            />
          ))}
        </div>
      </div>
    </div>
  );
}
