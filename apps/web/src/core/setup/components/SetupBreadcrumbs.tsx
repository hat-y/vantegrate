'use client';

import React from 'react';
import Link from 'next/link';

export type SetupCrumb = {
  label: string;
  href?: string;
};

/** Default target in /setup for intermediate task-group crumbs that have no dedicated landing page. */
const GROUP_HREF: Record<string, string> = {
  'Personas y acceso': '/setup#setup-home-personas',
  Usuario: '/setup#setup-home-personas',
  Administración: '/setup#setup-home-personas',
  Empresa: '/setup#setup-home-empresa',
  'Apps y menú': '/setup#setup-home-apps',
  Integraciones: '/setup#setup-home-integraciones',
  Aplicaciones: '/setup#setup-home-aplicaciones',
  Sellium: '/setup#setup-home-sellium',
  Consola: '/setup#setup-home-sellium',
  Agentes: '/setup#setup-home-sellium',
  Arconte: '/setup#setup-home-arconte',
  VantiOS: '/setup#setup-home-vantios',
};

/**
 * Shared Setup breadcrumbs. Include group labels (e.g. Empresa) when the
 * sidebar shows them so crumbs mirror the tree and every ancestor navigates.
 */
export function SetupBreadcrumbs({ crumbs }: { crumbs: SetupCrumb[] }) {
  return (
    <nav className="mb-1 text-xs text-text-muted" aria-label="Migas">
      {crumbs.map((crumb, index) => {
        const isLast = index === crumbs.length - 1;
        const href = !isLast ? (crumb.href ?? GROUP_HREF[crumb.label]) : undefined;
        return (
          <React.Fragment key={`${crumb.label}-${index}`}>
            {index > 0 ? <span className="mx-2">/</span> : null}
            {href ? (
              <Link
                href={href}
                className="relative inline-flex min-h-6 items-center underline-offset-2 after:absolute after:-inset-x-1 after:-inset-y-3.5 sm:after:hidden transition-colors hover:text-primary hover:underline"
              >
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
