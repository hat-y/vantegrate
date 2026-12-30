import type { NavApp, NavTab } from '@/core/navigation/types';

// Pure URL helpers (no 'use client'): shared by the client shell and the server landing page.

/**
 * Apps whose tab URL lives at the root (`/<slug>`) instead of under the
 * app prefix (`/<appName>/<slug>`). Currently unused — CRM object tabs
 * use redirects into `/sellium/...` routes. Workspace tabs (chat-console) keep
 * `/<appName>/<slug>` because their page modules live
 * `app/(app)/sellium/...`.
 */
export const ROOT_LEVEL_SLUGS = new Set<string>();

/**
 * Build the URL for a tab given only its app+slug pair. Used both by the
 * launcher (when calling `openTabOrFocus`) and by `AppShell` (when
 * computing which workspace tab is "active" for highlighting). Keeping a
 * single canonical implementation ensures the URL the launcher navigates
 * to matches the URL `AppShell` uses for the `active` highlight check.
 */
export function buildTabHref(appName: string, tabSlug: string): string {
  if (ROOT_LEVEL_SLUGS.has(tabSlug.toLowerCase())) {
    return `/${tabSlug.toLowerCase()}`;
  }
  return `/${appName.toLowerCase()}/${tabSlug.toLowerCase()}`;
}

/**
 * The screen a tab opens. The console is one screen that both Sellium and Arconte list
 * (AGENTS.md, lesson 10): whichever door it was opened by, it is one tab.
 */
export function screenKey(appName: string, tabSlug: string): string {
  const route = `${appName}|${tabSlug}`.toLowerCase();
  return route === 'arconte|consola' ? 'sellium|chat-console' : route;
}

/** A screen that more than one app lists: it belongs to none of them in particular. */
export function isSharedScreen(appName: string, tabSlug: string): boolean {
  return screenKey(appName, tabSlug) === 'sellium|chat-console';
}

export function hrefFor(app: NavApp, tab: NavTab): string {
  return buildTabHref(app.NAME, tab.SLUG);
}
