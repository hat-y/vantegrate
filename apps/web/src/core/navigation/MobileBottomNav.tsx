'use client';

import React from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { LayoutGrid } from 'lucide-react';
import { useLauncherNavigation } from '@/core/navigation/useLauncherNavigation';
import { useTabs } from '@/core/tabs/useTabs';
import { hrefFor } from '@/core/tabs/VantegrateCatalogAdapter';
import type { NavApp, NavTab } from '@/core/tabs/types';
import { VantiosLogo } from '@/core/modules/vantios/VantiosLogo';
import {
  iconForNavTab,
  pickMobileBarTabs,
  resolveMobileActiveApp,
} from '@/core/navigation/mobileNavHelpers';

export interface MobileBottomNavProps {
  vantios: boolean;
  vantiosOpen: boolean;
  onToggleVantios: () => void;
  appsOpen: boolean;
  onToggleApps: () => void;
  onNavigate?: () => void;
}

/**
 * Compact mobile bottom navigation bar (`< md`) combining up to 3 active-app tabs,
 * the centered VantiOS trigger (when licensed), and the Aplicaciones drawer toggle.
 */
export function MobileBottomNav({
  vantios,
  vantiosOpen,
  onToggleVantios,
  appsOpen,
  onToggleApps,
  onNavigate,
}: MobileBottomNavProps) {
  const pathname = usePathname();
  const router = useRouter();
  const { apps } = useLauncherNavigation();
  const { openTabOrFocus, state } = useTabs();

  const activeApp = resolveMobileActiveApp(apps, pathname, state.tabs);
  const barTabs = pickMobileBarTabs(activeApp, 3);

  const openTab = (app: NavApp, tab: NavTab): void => {
    openTabOrFocus({
      kind: 'route-resolved',
      appName: app.NAME.toLowerCase(),
      tabSlug: tab.SLUG,
      componentKey: tab.COMPONENT_KEY,
      label: tab.LABEL,
      pinned: false,
    });
    router.push(hrefFor(app, tab));
    onNavigate?.();
  };

  const renderTabSlot = (tab: NavTab | undefined, slotKey: string) => {
    if (!activeApp || !tab) {
      return <div key={slotKey} aria-hidden="true" />;
    }
    const href = hrefFor(activeApp, tab);
    const active = !appsOpen && pathname === href;
    const Icon = iconForNavTab(tab);

    return (
      <button
        key={`${activeApp.ID}-${tab.ID}`}
        type="button"
        onClick={() => openTab(activeApp, tab)}
        aria-current={active ? 'page' : undefined}
        className={[
          'relative flex h-14 min-w-0 flex-col items-center justify-center gap-1 px-1 pt-1 text-[11px] leading-none transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary',
          active ? 'font-bold text-primary' : 'font-semibold text-text-muted hover:text-text-main',
        ].join(' ')}
      >
        {active ? (
          <span
            aria-hidden="true"
            className="absolute top-0 left-1/2 h-0.5 w-6 -translate-x-1/2 rounded-b-full bg-primary"
          />
        ) : null}
        <Icon className="h-5 w-5 shrink-0" aria-hidden="true" />
        <span className="max-w-full truncate">{tab.LABEL}</span>
      </button>
    );
  };

  const appsButton = (
    <button
      key="apps-trigger"
      type="button"
      onClick={onToggleApps}
      aria-expanded={appsOpen}
      aria-controls="mobile-apps-drawer"
      aria-haspopup="dialog"
      className={[
        'relative flex h-14 min-w-0 flex-col items-center justify-center gap-1 px-1 pt-1 text-[11px] leading-none transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary',
        appsOpen ? 'font-bold text-primary' : 'font-semibold text-text-muted hover:text-text-main',
      ].join(' ')}
    >
      {appsOpen ? (
        <span
          aria-hidden="true"
          className="absolute top-0 left-1/2 h-0.5 w-6 -translate-x-1/2 rounded-b-full bg-primary"
        />
      ) : null}
      <LayoutGrid className="h-5 w-5 shrink-0" aria-hidden="true" />
      <span className="max-w-full truncate">Apps</span>
    </button>
  );

  return (
    <nav
      aria-label="Navegación móvil"
      data-testid="mobile-bottom-nav"
      className="fixed inset-x-0 bottom-0 z-40 border-t border-border-subtle bg-surface pb-[env(safe-area-inset-bottom)] shadow-lg md:hidden"
    >
      <div
        className={[
          'grid h-16 items-end gap-0.5 px-1 pb-1',
          vantios ? 'grid-cols-5' : 'grid-cols-4',
        ].join(' ')}
      >
        {renderTabSlot(barTabs[0], 'slot-0')}
        {renderTabSlot(barTabs[1], 'slot-1')}

        {vantios ? (
          <button
            type="button"
            onClick={onToggleVantios}
            aria-haspopup="dialog"
            aria-controls="vantios-panel"
            aria-expanded={vantiosOpen}
            className="flex h-16 flex-col items-center justify-end gap-0.5 pb-1 text-[11px] font-bold leading-none text-text-main focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
            <span className="vantios-disc">
              <VantiosLogo size={44} />
            </span>
            <span>VantiOS</span>
          </button>
        ) : null}

        {renderTabSlot(barTabs[2], 'slot-2')}
        {appsButton}
      </div>
    </nav>
  );
}
