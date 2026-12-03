/**
 * Console feature permissions (non-object tools): comparator, chat, process, …
 *
 * Keys are backend-owned `resource:action` (no dots in resource).
 * Tab Settings (`tab.*`) stay separate; this matrix is the “qué puede hacer”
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
    id: 'comparator',
    resource: 'comparator',
    label: 'Agentes · A/B Benchmark',
    // Lives under Setup → Agentes, not a workspace NavApp tab.
    tabSlugs: [],
    actions: [
      { action: 'read', label: 'Leer' },
      { action: 'run', label: 'Ejecutar' },
    ],
  },
  {
    id: 'chat',
    resource: 'chat',
    label: 'Sellium · Chat Console',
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
    id: 'process',
    resource: 'process',
    label: 'Arconte · Procesar',
    tabSlugs: ['process'],
    actions: [
      { action: 'read', label: 'Leer' },
      { action: 'run', label: 'Ejecutar' },
    ],
  },
  {
    id: 'assistant_runtime',
    resource: 'assistant_runtime',
    label: 'Vantegrate · Assistant Runtime',
    // No dedicated nav tab yet — kept for grant round-trip / future tab.
    tabSlugs: [],
    actions: [
      { action: 'read', label: 'Leer' },
      { action: 'write', label: 'Escribir' },
    ],
  },
];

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
