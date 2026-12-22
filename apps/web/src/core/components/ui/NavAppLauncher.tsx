'use client';

import React, { useEffect, useRef, useState } from 'react';
import { useTabs } from '@/core/tabs/useTabs';
import { usePathname } from 'next/navigation';
import type { NavApp, NavTab } from '@/core/tabs/types';
import { useMenuKeyboard } from '@/core/hooks/useMenuKeyboard';
import { buildTabHref } from '@/core/tabs/VantegrateCatalogAdapter';

// Pre-PR9: local duplicated helpers — restored for the 2-commit split
// (PR9 consolidates this into core/tabs/VantegrateCatalogAdapter.tsx).
const ROOT_LEVEL_SLUGS = new Set(['customers', 'products', 'orders']);

function hrefFor(app: NavApp, tab: NavTab): string {
  if (ROOT_LEVEL_SLUGS.has(tab.SLUG.toLowerCase())) {
    return `/${tab.SLUG.toLowerCase()}`;
  }
  return `/${app.NAME.toLowerCase()}/${tab.SLUG.toLowerCase()}`;
}

export interface NavAppLauncherProps {
  app: NavApp;
}

// Top-bar launcher. Multi-tab NavApps (e.g. Sellium) render as a
// dropdown of their tabs; single-tab NavApps (Customers/Products/Orders)
// render as a Link that opens the tab directly.
export function NavAppLauncher({ app }: NavAppLauncherProps) {
  const pathname = usePathname();
  const tabs = useTabs();
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const { triggerRef, menuRef: attachItems, onTriggerKeyDown, onMenuKeyDown } = useMenuKeyboard(open, setOpen);

  useEffect(() => {
    if (!open) return;
    function handler(e: MouseEvent) {
      const target = e.target as Node | null;
      if (!target) return;
      if (containerRef.current && containerRef.current.contains(target)) return;
      setOpen(false);
    }
    function keyHandler(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.preventDefault();
        setOpen(false);
      }
    }
    document.addEventListener('mousedown', handler);
    document.addEventListener('keydown', keyHandler);
    return () => {
      document.removeEventListener('mousedown', handler);
      document.removeEventListener('keydown', keyHandler);
    };
  }, [open]);

  const isSingleTab = app.tabs.length === 1;

  const resolveHref = (t: NavTab): string => hrefFor(app, t);

  const isActive = app.tabs.some((t) => pathname === resolveHref(t));

  if (isSingleTab && app.tabs[0]) {
    const tab = app.tabs[0];
    return (
      <button
        type="button"
        onClick={() => {
          tabs.openTabOrFocus({
            kind: 'route-resolved',
            appName: app.NAME.toLowerCase(),
            tabSlug: tab.SLUG,
            componentKey: tab.COMPONENT_KEY,
            label: tab.LABEL,
            pinned: false,
          });
          window.location.href = resolveHref(tab);
        }}
        className={[
          'text-sm font-semibold transition-colors',
          isActive
            ? 'text-primary'
            : 'text-text-muted hover:text-primary',
        ].join(' ')}
      >
        {tab.LABEL}
      </button>
    );
  }

  // Multi-tab: dropdown with the NavApp label as trigger.
  return (
    <div ref={containerRef} className="relative">
      <button
        ref={triggerRef}
        onKeyDown={onTriggerKeyDown}
        type="button"
        aria-label={`${app.LABEL} — abrir app`}
        aria-expanded={open}
        aria-haspopup="menu"
        onClick={() => setOpen((v) => !v)}
        className={[
          'inline-flex items-center gap-1 text-sm font-semibold transition-colors',
          isActive
            ? 'text-primary'
            : 'text-text-muted hover:text-primary',
        ].join(' ')}
      >
        {app.LABEL}
        <svg
          className={`h-3 w-3 transition-transform ${open ? 'rotate-180' : ''}`}
          viewBox="0 0 12 12"
          fill="none"
          aria-hidden="true"
        >
          <path
            d="M2 4l4 4 4-4"
            stroke="currentColor"
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </button>
      {open && (
        <div
          role="menu"
          ref={attachItems}
          onKeyDown={onMenuKeyDown}
          aria-label={app.LABEL}
          data-testid={`navapp-launcher-${app.NAME}`}
          className="absolute left-0 top-full z-50 mt-2 min-w-[220px] rounded-md border border-border-subtle bg-surface py-1 shadow-card"
        >
          {app.tabs.map((t) => {
            const href = resolveHref(t);
            const tabActive = pathname === href;
            return (
              <button
                key={t.SLUG}
                type="button"
                role="menuitem"
                onClick={() => {
                  tabs.openTabOrFocus({
                    kind: 'route-resolved',
                    appName: app.NAME.toLowerCase(),
                    tabSlug: t.SLUG,
                    componentKey: t.COMPONENT_KEY,
                    label: t.LABEL,
                    pinned: false,
                  });
                  setOpen(false);
                  window.location.href = href;
                }}
                className={[
                  'flex w-full items-center justify-between px-3 py-1.5 text-left text-sm transition-colors',
                  tabActive
                    ? 'bg-surface-alt text-primary font-semibold'
                    : 'text-text-main hover:bg-surface-alt',
                ].join(' ')}
              >
                <span>{t.LABEL}</span>
                {tabActive && <span className="text-xs">●</span>}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
