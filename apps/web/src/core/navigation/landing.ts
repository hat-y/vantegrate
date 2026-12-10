import type { NavApp } from './types';
import { hrefFor } from '@/core/tabs/tabHref';

/** The one route that decides where a user lands (see `resolveLanding`). */
export const LANDING_PATH = '/inicio';

/** Cookie the client writes when the user enters an app; the server reads it to land there. */
export const LAST_APP_COOKIE = 'vantegrate_last_app';

/**
 * URL of an app's entry tab: its first Default-On tab, else its first tab (the navigation the
 * backend returned is already filtered by what the user can see). `null` for an app with no tab.
 */
export function appEntryHref(app: NavApp): string | null {
  const tab = app.tabs.find((t) => t.DEFAULT_ON === true) ?? app.tabs[0];
  return tab ? hrefFor(app, tab) : null;
}

export interface LandingInput {
  /** The caller's visible apps (`GET /api/navigation`). */
  apps: NavApp[];
  /** Value of the last-app cookie, untrusted. */
  lastApp?: string | null;
  /** `GET /api/v1/auth/me` `defaultAppSlug`. */
  defaultAppSlug?: string | null;
}

/**
 * Where to land (ui-espanol-inicio S6/S7/S10): (a) the last app used, if the user can still see
 * it; else (b) the default app of their first permission set group; else (c) the first visible
 * app; else `null` (the "sin aplicaciones" page).
 */
export function resolveLanding({ apps, lastApp, defaultAppSlug }: LandingInput): string | null {
  const entry = (slug: string | null | undefined): string | null => {
    if (!slug) return null;
    const app = apps.find((a) => a.NAME.toLowerCase() === slug.toLowerCase());
    return app ? appEntryHref(app) : null;
  };
  const first = (): string | null => {
    for (const app of apps) {
      const href = appEntryHref(app);
      if (href) return href;
    }
    return null;
  };
  return entry(lastApp) ?? entry(defaultAppSlug) ?? first();
}

/** Client side: remember the app the user just entered (read by the server on the next landing). */
export function rememberLastApp(slug: string): void {
  if (typeof document === 'undefined' || !slug) return;
  document.cookie = `${LAST_APP_COOKIE}=${encodeURIComponent(slug.toLowerCase())}; path=/; max-age=31536000; SameSite=Lax`;
}
