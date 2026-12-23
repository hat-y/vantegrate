import type { LucideIcon } from 'lucide-react';
import {
  BarChart3,
  FileText,
  Layers,
  LayoutDashboard,
  MessageSquare,
  Package,
  ShoppingBag,
  Tag,
  Users,
} from 'lucide-react';
import { hrefFor } from '@/core/tabs/VantegrateCatalogAdapter';
import type { NavApp, NavTab, Tab } from '@/core/tabs/types';
import { menuTabs } from '@/core/navigation/menuTabs';

/**
 * Resolves which app context to surface in mobile navigation based on the current pathname,
 * recently active open tabs, and finally the first licensed app.
 */
export function resolveMobileActiveApp(
  apps: readonly NavApp[],
  pathname: string | null,
  openTabs: readonly Tab[],
): NavApp | null {
  if (apps.length === 0) return null;

  if (pathname) {
    const exactMatch = apps.find((app) => app.tabs.some((tab) => hrefFor(app, tab) === pathname));
    if (exactMatch) return exactMatch;

    const firstSegment = pathname.split('/').filter(Boolean)[0]?.toLowerCase();
    if (firstSegment) {
      const segmentMatch = apps.find((app) => app.NAME.toLowerCase() === firstSegment);
      if (segmentMatch) return segmentMatch;
    }
  }

  let latestApp: NavApp | null = null;
  let latestAccess = -1;
  for (const app of apps) {
    const appName = app.NAME.toLowerCase();
    for (const tab of openTabs) {
      if (tab.pinned || tab.appName.toLowerCase() !== appName) continue;
      if (tab.lastAccessedAt > latestAccess) {
        latestAccess = tab.lastAccessedAt;
        latestApp = app;
      }
    }
  }

  return latestApp ?? apps[0] ?? null;
}

/**
 * Picks up to `limit` primary tabs for the mobile bottom bar, placing DEFAULT_ON tabs first
 * and preserving backend SORT_ORDER ascending within each group.
 */
export function pickMobileBarTabs(app: NavApp | null, limit = 3): NavTab[] {
  if (!app || app.tabs.length === 0) return [];
  const sorted = menuTabs(app).sort((a, b) => {
    const aOn = a.DEFAULT_ON === true ? 0 : 1;
    const bOn = b.DEFAULT_ON === true ? 0 : 1;
    if (aOn !== bOn) return aOn - bOn;
    return a.SORT_ORDER - b.SORT_ORDER;
  });
  return sorted.slice(0, limit);
}

/**
 * Resolves a concise semantic icon for a navigation tab using its slug / componentKey.
 */
export function iconForNavTab(tab: Pick<NavTab, 'SLUG' | 'COMPONENT_KEY'>): LucideIcon {
  const slug = tab.SLUG.toLowerCase();
  const component = tab.COMPONENT_KEY.toLowerCase();

  if (slug === 'panel' || component.includes('panel')) return LayoutDashboard;
  if (slug === 'consola' || slug === 'chat-console' || component.includes('console')) {
    return MessageSquare;
  }
  if (slug === 'orders' || component.includes('order')) return ShoppingBag;
  if (slug === 'customers' || component.includes('customer')) return Users;
  if (slug === 'products' || component.includes('product')) return Package;
  if (slug === 'categories' || component.includes('categor')) return Tag;
  if (slug === 'estadisticas' || component.includes('insight') || component.includes('stat')) {
    return BarChart3;
  }
  if (slug === 'mesa' || component.includes('mesa') || component.includes('document')) {
    return FileText;
  }
  return Layers;
}
