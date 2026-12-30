'use client';

/**
 * ActiveAppBadge — Salesforce-style "one app launcher open at a time" pill.
 *
 * Sits next to the workspace tab bar in AppShell's second header. Surfaces
 * the currently-active catalog app's icon + label so the user always knows
 * which app context they're in — even when the workspace tab bar is
 * scrolled, even when the catalog has many apps, and even when the user
 * navigates between them on the top bar.
 *
 * Contract:
 *   - Reads `useTabs()` for `state.tabs`.
 *   - Reads the backend navigation store (`GET /api/navigation`) to enumerate apps.
 *   - An app "has open tabs" iff at least one of its tabs is open AND
 *     non-pinned in `state.tabs` (matches the algorithm in AppLauncher
 *     and OpenAppsSidebar — `${appName.toLowerCase()}|${tab.SLUG.toLowerCase()}`).
 *   - Single-active semantics: when multiple apps have open tabs, the
 *     one whose most-recently-accessed open tab has the highest
 *     `lastAccessedAt` wins. Ties fall back to `orderForBar`'s
 *     pinned/normal order so the algorithm is deterministic.
 *     The rule lives in `core/tabs/activeApp.ts`, shared with the tab bar.
 *   - Returns `null` when no catalog app has any open + non-pinned tab
 *     (e.g. only the pinned dashboard is open, or nothing is open).
 *   - Icon: `<AppIcon>` resolves known icons (`chat_bubble`, `arconte`,
 *     `revio`); unknown / null ICON falls back to `LABEL[0]` uppercased,
 *     identical to AppLauncherGeneric and OpenAppsSidebar.
 *   - Light-mode only (Sellium design system constraint).
 *
 * Styling: text + icon with a trailing rule separator into the tab rail —
 * same primary accent the AppLauncher and OpenAppsSidebar use for the
 * active-app signal.
 */

import React from 'react';
import { AppIcon } from '@/core/components/AppIcon';
import { useActiveApp } from '@/core/tabs/activeApp';

export interface ActiveAppBadgeProps {
  className?: string;
}

export function ActiveAppBadge(
  props: ActiveAppBadgeProps,
): React.ReactElement | null {
  const { className } = props;
  const activeApp = useActiveApp();

  if (activeApp === null) return null;

  const icon = activeApp.ICON ? (
    <AppIcon name={activeApp.ICON} size={20} />
  ) : null;
  const fallbackLetter = activeApp.LABEL.slice(0, 1).toUpperCase();

  return (
    <div
      data-testid="active-app-badge"
      data-app-id={activeApp.NAME}
      aria-label={`Aplicación activa: ${activeApp.LABEL}`}
      className={[
        'flex items-center gap-1.5 px-1 py-1.5 text-text-main text-base whitespace-nowrap',
        className ?? '',
      ].join(' ')}
    >
      <div className="flex items-center gap-2" title={activeApp.LABEL}>
        <span className="w-6 h-6 flex items-center justify-center flex-shrink-0 text-primary">
          {icon ?? fallbackLetter}
        </span>
        <span className="truncate max-w-[120px] font-bold">{activeApp.LABEL}</span>
      </div>
      <span className="text-border-strong mx-2 font-light" aria-hidden="true">
        |
      </span>
    </div>
  );
}
