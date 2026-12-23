/**
 * Conjunto de permisos / Group detail deep-link panes (URL query sync).
 * Kept free of 'use client' so Server Components can parse searchParams.
 */

/** Where a pane belongs; a set shows `datos` and `apps` together, as «Permisos». */
export type EditorTab = 'resumen' | 'datos' | 'apps' | 'personas';

export type DetailPane =
  | { id: 'overview' }
  /** «Permisos»: the list of apps or, with `app`, one of them. */
  | { id: 'apps'; app?: string }
  | { id: 'object-settings' }
  | { id: 'object'; resource: string }
  | { id: 'tab'; tabId: string }
  | { id: 'assignments' }
  | { id: 'vantios' };

export type GroupDetailPane =
  | { id: 'overview' }
  | { id: 'components' }
  | { id: 'assignments' };

/** Parse deep-link pane from Setup query (`pane`, `resource`, `tabId`). */
export function parseDetailPane(query: {
  pane?: string | null;
  resource?: string | null;
  tabId?: string | null;
  app?: string | null;
}): DetailPane {
  const pane = query.pane?.trim() || 'overview';
  if (pane === 'object-settings') return { id: 'object-settings' };
  if (pane === 'assignments') return { id: 'assignments' };
  if (pane === 'vantios') return { id: 'vantios' };
  if (pane === 'apps') return query.app?.trim() ? { id: 'apps', app: query.app.trim() } : { id: 'apps' };
  if (pane === 'object' && query.resource?.trim()) {
    return { id: 'object', resource: query.resource.trim() };
  }
  if (pane === 'tab' && query.tabId?.trim()) {
    return { id: 'tab', tabId: query.tabId.trim() };
  }
  return { id: 'overview' };
}

/** Parse grupo de conjuntos de permisos detail pane (`overview` | `components` | `assignments`). */
export function parseGroupDetailPane(query: {
  pane?: string | null;
}): GroupDetailPane {
  const pane = query.pane?.trim() || 'overview';
  if (pane === 'components') return { id: 'components' };
  if (pane === 'assignments') return { id: 'assignments' };
  return { id: 'overview' };
}

/** Query params for a detail pane (omit overview defaults). */
export function detailPaneSearchParams(
  pane: DetailPane,
): Record<string, string> {
  switch (pane.id) {
    case 'object-settings':
      return { pane: 'object-settings' };
    case 'assignments':
      return { pane: 'assignments' };
    case 'vantios':
      return { pane: 'vantios' };
    case 'apps':
      return pane.app ? { pane: 'apps', app: pane.app } : { pane: 'apps' };
    case 'object':
      return { pane: 'object', resource: pane.resource };
    case 'tab':
      return { pane: 'tab', tabId: pane.tabId };
    default:
      return {};
  }
}

/** Query params for a Group detail pane. */
export function groupDetailPaneSearchParams(
  pane: GroupDetailPane,
): Record<string, string> {
  if (pane.id === 'overview') return {};
  return { pane: pane.id };
}

/** The tab a deep link opens, old panes of objects, tabs and VantiOS included. */
export function tabOfPane(pane: DetailPane): EditorTab {
  switch (pane.id) {
    case 'object-settings':
    case 'object':
      return 'datos';
    case 'apps':
    case 'tab':
    case 'vantios':
      return 'apps';
    case 'assignments':
      return 'personas';
    default:
      return 'resumen';
  }
}
