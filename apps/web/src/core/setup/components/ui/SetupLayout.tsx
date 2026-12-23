import React from 'react';

/** Boxes side by side that share one height; one per row on narrow widths. */
export function SetupBoxRow({ children }: { children: React.ReactNode }) {
  return (
    <div data-setup-row="" className="grid gap-4 @[720px]/workspace:grid-cols-2">
      {children}
    </div>
  );
}

/** Settings with a right column, which only shows the effect of those settings. */
export function SetupColumns({ aside, children }: { aside: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="grid gap-5 @[960px]/workspace:grid-cols-[minmax(0,1fr)_340px] @[960px]/workspace:items-start">
      <div className="min-w-0 space-y-5">{children}</div>
      <aside className="min-w-0 space-y-4">{aside}</aside>
    </div>
  );
}
