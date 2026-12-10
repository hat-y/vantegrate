import type { NavAppDto, NavigationDto } from '@vantegrate/api-types';
import type { NavApp, NavTab } from './types';

/**
 * Maps the `GET /api/v1/navigation` payload (typeshare `NavigationDto`) to the `NavApp`
 * shape the launcher renders. The backend already filtered by grants (default-deny):
 * every app/tab received is shown, nothing is added. Presentation (icons) comes from
 * the backend `icon` field; there is no static fallback.
 */
export function navigationToNavApps(dto: NavigationDto): NavApp[] {
  return [...dto.apps]
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .map(toNavApp);
}

function toNavApp(app: NavAppDto): NavApp {
  const tabs: NavTab[] = [...app.tabs]
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .map((t) => ({
      // Object tabs keep the `tab-dynamic-<objectApiName>` id the page dispatches to EntityScreen.
      ID: t.objectApiName
        ? `tab-dynamic-${t.objectApiName}`
        : `tab-${app.slug}-${t.slug}`,
      APP_ID: `app-${app.slug}`,
      LABEL: t.label,
      COMPONENT_KEY: t.componentKey ?? '',
      SORT_ORDER: t.sortOrder,
      SLUG: t.slug,
      DEFAULT_ON: t.defaultOn,
      ...(t.objectApiName ? { OBJECT_API_NAME: t.objectApiName } : {}),
    }));
  return {
    ID: `app-${app.slug}`,
    NAME: app.slug,
    LABEL: app.label,
    ICON: app.icon ?? null,
    SORT_ORDER: app.sortOrder,
    tabs,
  };
}

/** Narrow an unknown JSON body to `NavigationDto` (fail-closed on any other shape). */
export function parseNavigationDto(raw: unknown): NavigationDto | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const apps = (raw as { apps?: unknown }).apps;
  if (!Array.isArray(apps)) return null;
  for (const a of apps) {
    if (typeof a !== 'object' || a === null) return null;
    const o = a as Record<string, unknown>;
    if (typeof o.slug !== 'string' || typeof o.label !== 'string' || !Array.isArray(o.tabs)) {
      return null;
    }
    for (const t of o.tabs) {
      if (typeof t !== 'object' || t === null) return null;
      const tt = t as Record<string, unknown>;
      if (typeof tt.slug !== 'string' || typeof tt.label !== 'string') return null;
    }
  }
  return raw as NavigationDto;
}
