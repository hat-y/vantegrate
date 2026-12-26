'use client';

import React, { useEffect, useMemo } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { onShellStale } from '../shellRefresh';
import { recordSetupVisit } from '@/core/tabs/setupRecents';
import type { SetupSection } from '../types';
import { setupNavFor } from '../nav';
import { SetupSidebar } from './SetupSidebar';
import { publishSetupNav } from './SetupQuickFindContext';
import { PagePending } from './PagePending';

export interface SetupShellProps {
  /** Registry sections the caller may see (`setupSectionsFor`); the shell regroups them by task. */
  sections: SetupSection[];
  children: React.ReactNode;
}

/** The page of the menu the address belongs to (a detail stays under its list). */
function menuPageOf(nav: readonly SetupSection[], pathname: string): string | undefined {
  return nav
    .flatMap((s) => [...s.items, ...(s.groups ?? []).flatMap((g) => g.items)])
    .map((item) => item.HREF)
    .find((href) => !!href && (pathname === href || pathname.startsWith(`${href}/`)));
}

/**
 * Persistent container-aware Setup chrome on every /setup page. When `<main>` is >= 920px wide,
 * renders a sticky left menu below the 56px top bar; below that (mobile, tablet, and laptop with
 * VantiOS docked side by side) `/setup` is the list of areas and each page links back to it.
 */
export function SetupShell({ sections, children }: SetupShellProps) {
  const pathname = usePathname() ?? '';
  const router = useRouter();
  const nav = useMemo(() => setupNavFor(sections), [sections]);
  const page = useMemo(() => menuPageOf(nav, pathname), [nav, pathname]);

  useEffect(() => onShellStale(() => router.refresh()), [router]);

  useEffect(() => {
    publishSetupNav(nav);
    return () => publishSetupNav(null);
  }, [nav]);

  useEffect(() => {
    if (page) recordSetupVisit(page);
  }, [page]);

  return (
    <div
      data-tone="neutral"
      className="grid grid-cols-1 @[920px]/workspace:min-h-[calc(100vh-3.5rem)] @[920px]/workspace:grid-cols-[248px_minmax(0,1fr)]"
    >
      <aside className="hidden border-r border-border-subtle bg-surface @[920px]/workspace:sticky @[920px]/workspace:top-14 @[920px]/workspace:block @[920px]/workspace:h-[calc(100dvh-3.5rem)] @[920px]/workspace:self-start @[920px]/workspace:overflow-y-auto">
        <div className="px-3 pb-5 pt-4">
          <SetupSidebar sections={nav} />
        </div>
      </aside>

      <div className="min-w-0 bg-background px-4 py-5 pb-24 sm:px-6 @[920px]/workspace:px-8 @[920px]/workspace:py-6 @[920px]/workspace:pb-24">
        <PagePending pathname={pathname}>{children}</PagePending>
      </div>
    </div>
  );
}
