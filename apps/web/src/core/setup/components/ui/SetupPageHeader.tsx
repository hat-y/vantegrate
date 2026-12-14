'use client';

import React from 'react';
import { SetupBreadcrumbs, type SetupCrumb } from '../SetupBreadcrumbs';

/** Page head: crumbs, the single h1, one line of description and the page actions on the right. */
export function SetupPageHeader({
  crumbs,
  title,
  description,
  actions,
}: {
  crumbs: SetupCrumb[];
  title: string;
  description?: string;
  actions?: React.ReactNode;
}) {
  return (
    <header className="flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0">
        <SetupBreadcrumbs crumbs={crumbs} />
        <h1 className="font-display text-2xl font-bold text-text-main">{title}</h1>
        {description ? (
          <p className="mt-1 max-w-[65ch] text-sm text-text-muted">{description}</p>
        ) : null}
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </header>
  );
}
