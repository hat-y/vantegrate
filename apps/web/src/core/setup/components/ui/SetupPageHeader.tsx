'use client';

import React from 'react';
import { SetupBreadcrumbs, type SetupCrumb } from '../SetupBreadcrumbs';

/** Page head: the way back (from `crumbs`, the trail of the page), the single h1, one line of description and the page actions on the right. */
export function SetupPageHeader({
  crumbs,
  title,
  badge,
  description,
  actions,
}: {
  crumbs: SetupCrumb[];
  title: string;
  /** State next to the title. */
  badge?: React.ReactNode;
  description?: string;
  actions?: React.ReactNode;
}) {
  return (
    <header className="flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0">
        <SetupBreadcrumbs crumbs={crumbs} />
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <h1 className="min-w-0 font-display [overflow-wrap:anywhere] text-2xl font-bold text-primary">{title}</h1>
          {badge}
        </div>
        {description ? (
          <p className="mt-1 max-w-[56ch] text-sm text-text-muted [overflow-wrap:anywhere]">{description}</p>
        ) : null}
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </header>
  );
}
