/**
 * Console feature permissions (non-object tools): chat, assistant runtime, …
 *
 * Keys are backend-owned `resource:action` (no dots in resource).
 * Configuración de pestañas (`tab.*`) stay separate; this matrix is the “qué puede hacer”
 * layer next to Available / Visible.
 */

export type FeatureActionDef = {
  action: string;
  label: string;
};

export type ConsoleFeatureDef = {
  /** Stable id for React keys */
  id: string;
  resource: string;
  label: string;
  /** Nav tab SLUGs that open this feature pane */
  tabSlugs: ReadonlyArray<string>;
  actions: ReadonlyArray<FeatureActionDef>;
};

export type FeatureCapabilityRow = {
  resource: string;
  label: string;
  /** action → granted */
  enabled: Record<string, boolean>;
};

/**
 * Front catalog until GET /api/setup/feature-catalog exists.
 * Keep in sync with bravik-back seed (scripts/seed-rbac-only.ts).
 */
export const CONSOLE_FEATURE_CATALOG: ReadonlyArray<ConsoleFeatureDef> = [
  {
    id: 'chat',
    resource: 'chat',
    label: 'Sellium · Consola',
    tabSlugs: ['chat-console'],
    actions: [
      { action: 'read', label: 'Ver' },
      { action: 'send', label: 'Enviar' },
      { action: 'take_control', label: 'Tomar control' },
      { action: 'return_control', label: 'Devolver control' },
      { action: 'manage_folders', label: 'Gestionar carpetas' },
      { action: 'configure_agent', label: 'Configurar agente' },
    ],
  },
  {
    id: 'assistant_runtime',
    resource: 'assistant_runtime',
    label: 'Vantegrate · Asistente (runtime)',
    // No dedicated nav tab yet. Rust has no `:write` action (grants.rs); the runtime is gated
    // by `setup:manage` + the module licence, so only `read` is kept for the grant round-trip.
    tabSlugs: [],
    actions: [
      { action: 'read', label: 'Leer' },
    ],
  },
];

/**
 * An action of an app that the backend checks but does not tie to a tab (Arconte's documents).
 * `key` is the grant, written exactly as the backend reads it; `dependsOn` lists the grants that
 * must be on before this one can be (turning those off clears this one, explicitly).
 */
export type AppActionDef = {
  appName: string;
  key: string;
  label: string;
  /** One line, user-facing: never a grant key. */
  hint: string;
  /** Deletes or sends data out, or cannot be undone: marked «sensible». */
  sensitive: boolean;
  dependsOn: ReadonlyArray<string>;
};

const ARCONTE_READ = 'arconte_documents:read';

/** Arconte: the grants checked by backend/crates/vantegrate-core-api/src/arconte_documents.rs. */
export const APP_LEVEL_ACTIONS: ReadonlyArray<AppActionDef> = [
  {
    appName: 'arconte',
    key: ARCONTE_READ,
    label: 'Ver documentos',
    hint: 'Ver facturas, estadísticas y precios de compra.',
    sensitive: false,
    dependsOn: [],
  },
  {
    appName: 'arconte',
    key: 'arconte_documents:edit',
    label: 'Editar y reprocesar',
    hint: 'Corregir datos, subir y volver a leer documentos.',
    sensitive: false,
    dependsOn: [ARCONTE_READ],
  },
  {
    appName: 'arconte',
    key: 'arconte_documents:delete',
    label: 'Eliminar documentos',
    hint: 'Borra documentos. No se puede deshacer.',
    sensitive: true,
    dependsOn: [ARCONTE_READ],
  },
  {
    appName: 'arconte',
    key: 'tool.arconte_approve:execute',
    label: 'Aprobar facturas',
    hint: 'Aprueba una factura leída por Arconte.',
    sensitive: true,
    dependsOn: [ARCONTE_READ],
  },
  {
    appName: 'arconte',
    key: 'tool.arconte_export:execute',
    label: 'Exportar facturas aprobadas',
    hint: 'Genera la exportación de las facturas aprobadas.',
    sensitive: true,
    dependsOn: [ARCONTE_READ],
  },
];

export function appActionsOf(
  appName: string,
  catalog: ReadonlyArray<AppActionDef> = APP_LEVEL_ACTIONS,
): ReadonlyArray<AppActionDef> {
  return catalog.filter((a) => a.appName === appName);
}

export function isAppActionGrantKey(
  key: string,
  catalog: ReadonlyArray<AppActionDef> = APP_LEVEL_ACTIONS,
): boolean {
  return catalog.some((a) => a.key === key);
}

export function featureGrantKey(resource: string, action: string): string {
  return `${resource}:${action}`;
}

export function isConsoleFeatureGrantKey(
  key: string,
  catalog: ReadonlyArray<ConsoleFeatureDef> = CONSOLE_FEATURE_CATALOG,
): boolean {
  const left = key.split(':')[0] ?? '';
  return catalog.some((f) => f.resource === left);
}

export function findFeatureForTabSlug(
  tabSlug: string,
  catalog: ReadonlyArray<ConsoleFeatureDef> = CONSOLE_FEATURE_CATALOG,
): ConsoleFeatureDef | undefined {
  const normalized = tabSlug.toLowerCase();
  return catalog.find((f) =>
    f.tabSlugs.some((s) => s.toLowerCase() === normalized),
  );
}

export function grantsToFeatureMatrix(
  grants: ReadonlyArray<string>,
  catalog: ReadonlyArray<ConsoleFeatureDef> = CONSOLE_FEATURE_CATALOG,
): FeatureCapabilityRow[] {
  const set = new Set(grants);
  return catalog.map((def) => {
    const enabled: Record<string, boolean> = {};
    for (const a of def.actions) {
      enabled[a.action] = set.has(featureGrantKey(def.resource, a.action));
    }
    return {
      resource: def.resource,
      label: def.label,
      enabled,
    };
  });
}

/**
 * Apply feature matrix → grants.
 * Replaces all keys owned by `catalog` resources; preserves everything else.
 */
export function featureMatrixToGrants(
  rows: ReadonlyArray<FeatureCapabilityRow>,
  existingGrants: ReadonlyArray<string> = [],
  catalog: ReadonlyArray<ConsoleFeatureDef> = CONSOLE_FEATURE_CATALOG,
): string[] {
  const preserved = existingGrants.filter(
    (key) => !isConsoleFeatureGrantKey(key, catalog),
  );
  const next = [...preserved];
  const byResource = new Map(rows.map((r) => [r.resource, r]));
  for (const def of catalog) {
    const row = byResource.get(def.resource);
    if (!row) continue;
    for (const a of def.actions) {
      if (row.enabled[a.action]) {
        next.push(featureGrantKey(def.resource, a.action));
      }
    }
  }
  return [...new Set(next)].sort();
}

export function featureAccessLabel(
  row: FeatureCapabilityRow,
  catalog: ReadonlyArray<ConsoleFeatureDef> = CONSOLE_FEATURE_CATALOG,
): string {
  const def = catalog.find((f) => f.resource === row.resource);
  if (!def) return 'Sin acceso';
  const on = def.actions
    .filter((a) => row.enabled[a.action])
    .map((a) => a.label);
  if (on.length === 0) return 'Sin acceso';
  return on.join(', ');
}
