'use client';

import React from 'react';
import Link from 'next/link';

export type SetupCrumb = {
  label: string;
  href?: string;
};

/**
 * Shared Setup breadcrumbs. Include group labels (e.g. Usuario) when the
 * sidebar shows them so crumbs mirror the tree.
 */
export function SetupBreadcrumbs({ crumbs }: { crumbs: SetupCrumb[] }) {
  return (
    <nav className="mb-2 text-xs text-text-muted" aria-label="Migas">
      {crumbs.map((crumb, index) => {
        const isLast = index === crumbs.length - 1;
        return (
          <React.Fragment key={`${crumb.label}-${index}`}>
            {index > 0 ? <span className="mx-1.5">/</span> : null}
            {crumb.href && !isLast ? (
              <Link href={crumb.href} className="hover:text-primary">
                {crumb.label}
              </Link>
            ) : isLast ? (
              <span className="font-semibold text-text-main">{crumb.label}</span>
            ) : (
              <span>{crumb.label}</span>
            )}
          </React.Fragment>
        );
      })}
    </nav>
  );
}
