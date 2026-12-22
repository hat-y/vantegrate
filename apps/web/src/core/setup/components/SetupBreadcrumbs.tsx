'use client';

import React from 'react';
import Link from 'next/link';
import { ChevronLeft } from 'lucide-react';

export type SetupCrumb = {
  label: string;
  href?: string;
};

/** Areas and apps have no page of their own: going back to one opens it in the list of `/setup`. */
const AREA_HREF: Record<string, string> = {
  'Personas y acceso': '/setup#personas',
  Empresa: '/setup#empresa',
  Integraciones: '/setup#integraciones',
  Sellium: '/setup#sellium',
  Arconte: '/setup#arconte',
  VantiOS: '/setup#vantios',
};

/**
 * The way back of a Setup page: a link to the parent of the current crumb. Where the menu is
 * showing it already says where you are, so only a detail keeps it (back to its list).
 */
export function SetupBreadcrumbs({ crumbs }: { crumbs: SetupCrumb[] }) {
  const parent = crumbs.at(-2);
  if (!parent) return null;
  const detail = !!parent.href && parent.href !== '/setup';
  return (
    <nav aria-label="Migas" className={detail ? 'mb-1' : 'mb-1 @[920px]/workspace:hidden'}>
      <Link
        href={parent.href ?? AREA_HREF[parent.label] ?? '/setup'}
        className="inline-flex min-h-11 items-center gap-1 text-sm font-semibold text-text-muted transition-colors hover:text-primary hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary sm:min-h-6"
      >
        <ChevronLeft className="size-4" aria-hidden="true" />
        {parent.label}
      </Link>
    </nav>
  );
}
