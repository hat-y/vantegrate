'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import Image from 'next/image';
import { usePathname } from 'next/navigation';
import { useTabs } from '@/core/tabs/useTabs';
import { WorkspaceTabBar } from '@/core/tabs/components/WorkspaceTabBar';
import { useBarTabs } from '@/core/tabs/hooks/useBarTabs';
import { SuiteBarIcons } from '@/core/components/ui/SuiteBarIcons';
import { AppLauncher } from '@/core/navigation/AppLauncher';
import { MobileBottomNav } from '@/core/navigation/MobileBottomNav';
import { MobileAppsDrawer } from '@/core/navigation/MobileAppsDrawer';
import { ActiveAppBadge } from '@/core/components/ui/ActiveAppBadge';
import GlobalSearch from '@/core/components/ui/GlobalSearch';
import { UserProfileDropdown } from '@/core/components/ui/UserProfileDropdown';
import { VantiosChatLoader } from '@/core/components/vantios/VantiosChatLoader';
import { installJwt401Interceptor } from '@/core/tabs/hooks/useLogoutCleanup';
import { useLogout } from '@/core/auth/useLogout';
import { LoginAsBanner } from '@/core/components/LoginAsBanner';
import { NewVersionNotice } from '@/core/version/NewVersionNotice';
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
  /** `photoUrl` of `/me`: in the account menu and next to what one writes to VantiOS. */
  photoUrl?: string | null;
  /** The build that rendered the page, to tell when the server moved on to another. */
  buildId?: string | null;
}

export default function AppShell({
  children,
  username,
  profile,
  permissionSetLabel = null,
  canManageSetup,
  vantios = false,
  actingAsName = null,
  photoUrl = null,
  buildId = null,
}: AppShellProps) {
  const pathname = usePathname();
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

  const { items: displayTabs, activate, close } = useBarTabs();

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
              photoUrl={photoUrl}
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
        {/* A flex item with automatic margins is as wide as its tabs ask: it has to be told the bar. */}
        <div className="mx-auto flex h-16 w-full min-w-0 max-w-7xl items-center gap-3 px-4 sm:px-6 lg:px-8">
          <div
            data-testid="active-app-badge-slot"
            className="flex-shrink-0 flex items-center"
          >
            <ActiveAppBadge />
          </div>
          <WorkspaceTabBar
            tabs={displayTabs}
            onActivate={activate}
            onPin={tabs.pinTab}
            onUnpin={tabs.unpinTab}
            onMove={tabs.moveTab}
            onClose={close}
            className="flex-1 min-w-0"
          />
        </div>
      </nav>

      <main
        className={
          pathname?.startsWith('/setup')
            ? '@container/workspace relative w-full flex-1 pb-20 md:pb-0'
            : '@container/workspace relative mx-auto w-full max-w-7xl flex-1 px-4 py-4 pb-24 sm:px-6 sm:py-8 md:pb-8 lg:px-8'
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
      <NewVersionNotice buildId={buildId} />
      {vantios ? (
        <VantiosChatLoader
          username={username}
          avatarUrl={photoUrl ?? undefined}
          open={vantiosOpen}
          onOpenChange={handleVantiosOpenChange}
        />
      ) : null}
    </div>
  );
}
