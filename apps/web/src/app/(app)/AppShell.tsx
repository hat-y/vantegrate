'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import Image from 'next/image';
import { usePathname, useRouter } from 'next/navigation';
import { useTabs } from '@/core/tabs/useTabs';
import {
  WorkspaceTabBar,
  type WorkspaceTabItem,
} from '@/core/tabs/components/WorkspaceTabBar';
import { orderForBar } from '@/core/tabs/orderForBar';
import { SuiteBarIcons } from '@/core/components/ui/SuiteBarIcons';
import { AppLauncher } from '@/core/navigation/AppLauncher';
import { MobileBottomNav } from '@/core/navigation/MobileBottomNav';
import { MobileAppsDrawer } from '@/core/navigation/MobileAppsDrawer';
import { ActiveAppBadge } from '@/core/components/ui/ActiveAppBadge';
import GlobalSearch from '@/core/components/ui/GlobalSearch';
import { UserProfileDropdown } from '@/core/components/ui/UserProfileDropdown';
import { VantiosChat } from '@/core/modules/vantios/VantiosChat';
import { buildTabHref } from '@/core/tabs/VantegrateCatalogAdapter';
import { installJwt401Interceptor } from '@/core/tabs/hooks/useLogoutCleanup';
import { useLogout } from '@/core/auth/useLogout';
import { LoginAsBanner } from '@/core/components/LoginAsBanner';
import '@/core/components/icons';

export interface AppShellProps {
  children: React.ReactNode;
  username: string;
  profile: string;
  /** Main permission set under the name (`/me` permissionSetLabel, user-profile S1); `null` shows «Sin conjunto de permisos». */
  permissionSetLabel?: string | null;
  /** `setup:manage` from /me (S23): the only gate of the Setup entries. */
  canManageSetup: boolean;
  /** Tenant holds the `vantios` licence. The chat is not an app in the launcher. */
  vantios?: boolean;
  /** Name of the person being viewed while an administrator is in «Ver como» (`/me` `actingAs`). */
  actingAsName?: string | null;
}

export default function AppShell({
  children,
  username,
  profile,
  permissionSetLabel = null,
  canManageSetup,
  vantios = false,
  actingAsName = null,
}: AppShellProps) {
  const pathname = usePathname();
  const router = useRouter();
  const tabs = useTabs();
  const [vantiosOpen, setVantiosOpen] = useState(false);
  const [appsDrawerOpen, setAppsDrawerOpen] = useState(false);

  const handleVantiosOpenChange = useCallback((next: boolean) => {
    setVantiosOpen(next);
    if (next) setAppsDrawerOpen(false);
  }, []);

  const handleToggleVantios = useCallback(() => {
    setVantiosOpen((prev) => {
      const next = !prev;
      if (next) setAppsDrawerOpen(false);
      return next;
    });
  }, []);

  const handleToggleApps = useCallback(() => {
    setAppsDrawerOpen((prev) => {
      const next = !prev;
      if (next) setVantiosOpen(false);
      return next;
    });
  }, []);

  const handleCloseApps = useCallback(() => {
    setAppsDrawerOpen(false);
  }, []);

  const handleMobileNavigate = useCallback(() => {
    setAppsDrawerOpen(false);
    setVantiosOpen(false);
  }, []);
  // `useLogout` is intentionally not wired into AppShell directly; the
  // UserProfileDropdown owns the logout click handler. Keep the import
  // path available for the future "Lock session" action and reference
  // it so eslint does not flag it as unused until that wiring lands.
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const _logout = useLogout();

  // The original "mounted" hydration guard (used to be: const
  // [mounted, setMounted] = useState(false); useEffect(() => setMounted(true), []);)
  // is no longer needed: the AppShell is rendered as a client component
  // ('use client' at the top of this file) and the tab-store hydration
  // uses the `mounted` callback in `tabs-config.ts` instead. Kept the
  // import path stable by leaving the state declaration commented out
  // until a real consumer lands.
  // const [mounted] = useState(() => true);

  useEffect(() => {
    // `onSessionExpired` runs when /api/auth/refresh fails after a 401,
    // clearing the workspace tab store so the next user does not see
    // this user's tabs. The interceptor itself hard-navigates to
    // /login — we only need to clean up local state here.
    const detach = installJwt401Interceptor(() => tabs.clear());
    return detach;
  }, [tabs]);

  // Display tabs = persisted tabs from the store.
  // The store is seeded by the launcher (explicit user picks) and by
  // TabsAutoTrack (implicit route navigation). At most one tab is active,
  // decided by the current pathname.
  //
  // `buildTabHref` is the canonical URL builder — reused with the launcher
  // so the URL the launcher navigates to matches the URL we highlight.
  // Without this, root-level tabs (customers/products/orders) would
  // compute href `/sellium/<slug>` here but the launcher pushes `/<slug>`,
  // so the workspace tab never lights up.
  const displayTabs = useMemo<WorkspaceTabItem[]>(() => {
    const out: WorkspaceTabItem[] = [];
    const seenByRoute = new Set<string>();
    const routeKey = (appName: string, tabSlug: string): string =>
      `${appName.toLowerCase()}|${tabSlug.toLowerCase()}`;

    // Use orderForBar to sort state.tabs by (pinnedAt ?? openedAt ASC,
    // id ASC) within pinned and normal blocks before converting to bar
    // items. The pinnedAt field is what drives the pinned-block order
    // (a tab pinned after another sits to its right, regardless of when
    // it was originally opened). It MUST be propagated to the
    // WorkspaceTabItem below, otherwise the bar re-sorts on openedAt
    // and the pin order is lost.
    const { pinned, normal } = orderForBar(tabs.state.tabs);
    const ordered = [...pinned, ...normal];

    for (const t of ordered) {
      const key = routeKey(t.appName, t.tabSlug);
      if (seenByRoute.has(key)) continue;
      seenByRoute.add(key);

      const href = buildTabHref(t.appName, t.tabSlug);

      out.push({
        id: t.id,
        label: t.label,
        pinned: t.pinned,
        closeable: !t.pinned,
        openedAt: t.openedAt,
        pinnedAt: t.pinnedAt,
        href,
        active: pathname === href,
        openedFrom: t.openedFrom,
      });
    }

    return out;
  }, [pathname, tabs.state.tabs]);

  const handleActivate = (id: string): void => {
    if (tabs.state.tabs.some((t) => t.id === id)) {
      tabs.activateTab(id);
    }
  };

  return (
    <div
      className={[
        'min-h-screen flex flex-col bg-background text-text-main font-body',
        // Room for the fixed «Ver como» banner so it never covers the end of the page.
        actingAsName ? 'pb-24 sm:pb-16' : '',
      ].join(' ')}
    >
      <header className="sticky top-0 z-50 bg-surface border-b border-border-subtle shadow-sm">
        <div className="mx-auto flex h-14 w-full min-w-0 max-w-7xl items-center gap-3 px-4 sm:px-6 lg:px-8">
          <div className="flex flex-shrink-0 items-center gap-4">
            <Link href="/inicio" aria-label="Volver al inicio">
              <Image
                src="/logo-vantegrate.svg"
                alt="Vantegrate"
                width={169}
                height={36}
                unoptimized
                priority
                className="h-9 w-auto object-contain"
              />
            </Link>
            <nav className="hidden md:flex items-center gap-4">
              <AppLauncher />
            </nav>
          </div>

          <div className="hidden min-w-0 flex-1 justify-center md:flex">
            <GlobalSearch />
          </div>

          <div className="flex flex-shrink-0 items-center gap-3">
            {canManageSetup ? (
              <>
                <SuiteBarIcons />
                <div className="h-4 w-px bg-border-subtle" />
              </>
            ) : null}
            <UserProfileDropdown
              username={username}
              profile={profile}
              permissionSetLabel={permissionSetLabel}
              canManageSetup={canManageSetup}
            />
          </div>
        </div>
      </header>

      <nav
        aria-label="Pestañas de trabajo"
        className={[
          'bg-surface-workspace border-b border-border-subtle sticky top-14 z-40 shadow-xs',
          // Setup is its own console surface — hide the workspace tab rail
          // so orientation matches Administración, not the app workspace.
          pathname?.startsWith('/setup') ? 'hidden' : 'hidden md:flex',
        ].join(' ')}
      >
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center gap-3">
          <div
            data-testid="active-app-badge-slot"
            className="flex-shrink-0 flex items-center"
          >
            <ActiveAppBadge />
          </div>
          <WorkspaceTabBar
            tabs={displayTabs}
            onActivate={handleActivate}
            onPin={tabs.pinTab}
            onUnpin={tabs.unpinTab}
            onMove={tabs.moveTab}
            onClose={(id) => {
              const item = displayTabs.find((t) => t.id === id);
              if (item && !item.closeable) return;
              // Mirror the reducer's pickNeighbor semantics, but
              // computed against the *visible* workspace (which
              // is built from state.tabs). When the closed tab was the active
              // one we navigate to the next-or-previous neighbor
              // so the URL doesn't get stranded on a route whose
              // tab no longer exists.
              const wasActive = !!item?.href && pathname === item.href;
              tabs.closeTab(id);
              if (wasActive) {
                const remaining = displayTabs.filter((t) => t.id !== id);
                const closedIdx = displayTabs.findIndex((t) => t.id === id);
                const nextTab =
                  remaining[closedIdx] ?? remaining[closedIdx - 1] ?? null;
                if (nextTab && nextTab.href) {
                  router.push(nextTab.href);
                } else {
                  // No tab left to navigate to: the landing route picks
                  // the app so the URL doesn't stay stranded on the
                  // closed tab's route.
                  router.push('/inicio');
                }
              }
            }}
            className="flex-1 min-w-0"
          />
        </div>
      </nav>

      <main
        className={
          pathname?.startsWith('/setup')
            ? '@container/workspace relative w-full flex-1 pb-20 md:pb-0'
            : '@container/workspace relative mx-auto w-full max-w-7xl flex-1 px-4 py-8 pb-24 sm:px-6 md:pb-8 lg:px-8'
        }
      >
        <section
          role="tabpanel"
          id="workspace-tab-panel"
          aria-labelledby={displayTabs.find((t) => t.active)?.id}
          tabIndex={0}
        >
          {children}
        </section>
      </main>
      <MobileBottomNav
        vantios={vantios}
        vantiosOpen={vantiosOpen}
        onToggleVantios={handleToggleVantios}
        appsOpen={appsDrawerOpen}
        onToggleApps={handleToggleApps}
        onNavigate={handleMobileNavigate}
      />
      <MobileAppsDrawer
        open={appsDrawerOpen}
        onClose={handleCloseApps}
        canManageSetup={canManageSetup}
      />
      {actingAsName ? <LoginAsBanner userName={actingAsName} /> : null}
      {vantios ? (
        <VantiosChat
          username={username}
          open={vantiosOpen}
          onOpenChange={handleVantiosOpenChange}
          embeddedInBottomNav
        />
      ) : null}
    </div>
  );
}
