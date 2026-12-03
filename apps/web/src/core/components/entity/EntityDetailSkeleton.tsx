import React from 'react';

/** Shared skeleton for entity detail routes — shown while RSC loads. */
export default function EntityDetailSkeleton() {
  return (
    <div
      className="space-y-6 animate-pulse"
      data-testid="entity-detail-skeleton"
      aria-busy="true"
      aria-label="Cargando registro"
    >
      <div className="h-4 w-40 rounded bg-surface-alt" />
      <div className="rounded-xl border border-border-subtle bg-surface-workspace p-5 space-y-4">
        <div className="flex justify-between gap-4">
          <div className="space-y-3 flex-1">
            <div className="h-8 w-1/2 rounded bg-surface-alt" />
            <div className="h-5 w-20 rounded bg-surface-alt" />
          </div>
          <div className="h-8 w-8 rounded bg-surface-alt" />
        </div>
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4 pt-2 border-t border-border-subtle">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="space-y-2">
              <div className="h-3 w-16 rounded bg-surface-alt" />
              <div className="h-4 w-28 rounded bg-surface-alt" />
            </div>
          ))}
        </div>
      </div>
      <div className="grid grid-cols-1 lg:grid-cols-[1fr_280px] gap-6">
        <div className="h-64 rounded-xl border border-border-subtle bg-surface" />
        <div className="h-48 rounded-xl border border-border-subtle bg-surface-workspace" />
      </div>
    </div>
  );
}
