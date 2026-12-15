/**
 * Conjunto de permisos / Group detail deep-link panes (URL query sync).
 * Kept free of 'use client' so Server Components can parse searchParams.
 */

/** The four tabs of a set: Resumen, Datos, Apps y acciones, Personas. */
export type EditorTab = 'resumen' | 'datos' | 'apps' | 'personas';

export type DetailPane =
  | { id: 'overview' }
  | { id: 'apps' }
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
}): DetailPane {
  const pane = query.pane?.trim() || 'overview';
  if (pane === 'object-settings') return { id: 'object-settings' };
  if (pane === 'assignments') return { id: 'assignments' };
  if (pane === 'vantios') return { id: 'vantios' };
  if (pane === 'apps') return { id: 'apps' };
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
      return { pane: 'apps' };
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

/** The tab a deep link opens: the old panes of the object, tab and VantiOS screens map onto the four tabs. */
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

/** The URL pane of a tab (`resource` keeps the object that is open in «Datos»). */
export function paneOfTab(tab: EditorTab, resource?: string): DetailPane {
  switch (tab) {
    case 'datos':
      return resource ? { id: 'object', resource } : { id: 'object-settings' };
    case 'apps':
      return { id: 'apps' };
    case 'personas':
      return { id: 'assignments' };
    default:
      return { id: 'overview' };
  }
}
