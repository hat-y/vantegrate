/**
 * Console feature permissions (non-object tools): chat, assistant runtime, …
 *
 * `tabSlugs` links the same console feature to both Sellium (`chat-console`) and
 * Arconte (`consola`). When an action carries `key`, that exact backend grant key
 * (`tool.chat-console-*:execute`) is read and written directly.
 */

export type FeatureActionDef = {
  action: string;
  label: string;
  /** Exact backend grant key when distinct from `${resource}:${action}`. */
  key?: string;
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
 * Front catalog synced with `backend/crates/vantegrate-core-types/src/chat.rs` (`CONSOLE_TOOLS` and `TOOL_SUMMARIZE`).
 */
export const CONSOLE_FEATURE_CATALOG: ReadonlyArray<ConsoleFeatureDef> = [
  {
    id: 'chat',
    resource: 'chat',
    label: 'Consola de chat',
    tabSlugs: ['chat-console', 'consola'],
    actions: [
      { action: 'read', key: 'tool.chat-console-read:execute', label: 'Ver conversaciones' },
      { action: 'send', key: 'tool.chat-console-send:execute', label: 'Enviar mensajes' },
      { action: 'take_control', key: 'tool.chat-console-take-control:execute', label: 'Tomar control' },
      { action: 'return_control', key: 'tool.chat-console-return-control:execute', label: 'Devolver control' },
      { action: 'transfer', key: 'tool.chat-console-transfer:execute', label: 'Asignar y transferir' },
      { action: 'close', key: 'tool.chat-console-close:execute', label: 'Cerrar y reabrir' },
      { action: 'dismiss', key: 'tool.chat-console-dismiss:execute', label: 'Descartar pedidos' },
      { action: 'summarize', key: 'tool.chat-console-summarize:execute', label: 'Resumir conversaciones con IA' },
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

/** Writes the Arconte feature switches and thresholds (Setup › Arconte). */
export const ARCONTE_SETTINGS_GRANT = 'tool.arconte-settings:execute';

/** Writes the chat folders and their rules (Setup › Sellium › Carpetas y reglas). */
export const CHAT_FOLDERS_GRANT = 'tool.chat-folders:execute';
/** See and change the channels of the company (Setup › Sellium › Canales). */
export const SELLIUM_CHANNELS_GRANT = 'tool.sellium-channels:execute';
/** Writes the bot environment of the organization (Setup). */
export const BOT_ENVIRONMENT_GRANT = 'tool.bot-environment:execute';
/** Writes the configuration of the chat assistant: drafts, publish, archive, personality. */
export const ASSISTANT_RUNTIME_GRANT = 'tool.assistant-runtime:execute';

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
    label: 'Editar documentos',
    hint: 'Corregir datos y subir documentos.',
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
    key: 'tool.arconte_reprocess:execute',
    label: 'Releer documentos',
    hint: 'Vuelve a leer un documento y reemplaza sus datos. Requiere editar documentos y que Releer esté activado en Arconte.',
    sensitive: true,
    dependsOn: ['arconte_documents:edit'],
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
  {
    appName: 'arconte',
    key: 'tool.arconte_void:execute',
    label: 'Anular documentos',
    hint: 'Anula un documento exportado: queda guardado y deja de sumar. No se puede deshacer.',
    sensitive: true,
    dependsOn: [ARCONTE_READ],
  },
  {
    appName: 'arconte',
    key: ARCONTE_SETTINGS_GRANT,
    label: 'Configurar Arconte',
    hint: 'Activa y desactiva las funciones de Arconte y cambia sus umbrales en Setup.',
    sensitive: true,
    dependsOn: [ARCONTE_READ],
  },
  {
    appName: 'sellium',
    key: 'tool.sellium-orders-confirm:execute',
    label: 'Confirmar pedidos',
    hint: 'Confirma un pedido y descuenta su stock. Volver a borrador pide además «Modificar los de todos» en Pedidos.',
    sensitive: false,
    dependsOn: [],
  },
  {
    appName: 'sellium',
    key: 'tool.sellium-orders-dispatch:execute',
    label: 'Despachar pedidos',
    hint: 'Envía y entrega los pedidos que la persona ve, sin poder editarlos. Para despachar todos, dale además «Ver los de todos» en Pedidos.',
    sensitive: false,
    dependsOn: [],
  },
  {
    appName: 'sellium',
    key: 'tool.sellium-orders-cancel:execute',
    label: 'Cancelar pedidos',
    hint: 'Cancela un pedido y devuelve su stock. No se puede deshacer.',
    sensitive: true,
    dependsOn: [],
  },
  {
    appName: 'sellium',
    key: 'tool.sellium-stock-adjust:execute',
    label: 'Ajustar stock',
    hint: 'Suma, resta o corrige las unidades de un producto, con su motivo o editando su stock. Pide poder editar productos.',
    sensitive: false,
    dependsOn: [],
  },
  {
    appName: 'sellium',
    key: SELLIUM_CHANNELS_GRANT,
    label: 'Canales',
    hint: 'Ve por dónde escriben los clientes y agrega o cambia esos canales. Las claves piden «Credenciales externas» y ver los mensajes, el permiso de la consola. Además hace falta «Administrar Configuración».',
    sensitive: true,
    dependsOn: [],
  },
  {
    appName: 'sellium',
    key: CHAT_FOLDERS_GRANT,
    label: 'Administrar carpetas y reglas del chat',
    hint: 'Crea, renombra, ordena y archiva carpetas, y crea o elimina las reglas que acomodan las conversaciones. Además hace falta «Administrar Configuración».',
    sensitive: true,
    dependsOn: [],
  },
  {
    appName: 'sellium',
    key: BOT_ENVIRONMENT_GRANT,
    label: 'Cambiar el entorno del bot',
    hint: 'Elige con qué entorno responde el bot de la organización. Además hace falta «Administrar Configuración».',
    sensitive: true,
    dependsOn: [],
  },
  {
    appName: 'sellium',
    key: ASSISTANT_RUNTIME_GRANT,
    label: 'Configurar el asistente del chat',
    hint: 'Crea, edita, publica, archiva y duplica la configuración del asistente, y cambia su personalidad desde la consola. Además hace falta «Administrar Configuración».',
    sensitive: true,
    dependsOn: [],
  },
  {
    appName: 'sellium',
    key: 'tool.sellium-export:execute',
    label: 'Exportar registros de Sellium',
    hint: 'Descarga en Excel o CSV los productos, clientes y pedidos que la persona ve, con los campos que puede leer.',
    sensitive: true,
    dependsOn: [],
  },
  {
    appName: 'sellium',
    key: 'tool.sellium-import:execute',
    label: 'Traer registros desde un archivo',
    hint: 'Crea y actualiza muchos productos, clientes y categorías desde un Excel o CSV. Pide además poder crearlos o editarlos.',
    sensitive: true,
    dependsOn: [],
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

export function featureGrantKey(
  resource: string,
  action: string,
  catalog: ReadonlyArray<ConsoleFeatureDef> = CONSOLE_FEATURE_CATALOG,
): string {
  const def = catalog.find((f) => f.resource === resource);
  const explicit = def?.actions.find((a) => a.action === action)?.key;
  return explicit ?? `${resource}:${action}`;
}

export function isConsoleFeatureGrantKey(
  key: string,
  catalog: ReadonlyArray<ConsoleFeatureDef> = CONSOLE_FEATURE_CATALOG,
): boolean {
  const left = key.split(':')[0] ?? '';
  if (catalog.some((f) => f.resource === left)) return true;
  return catalog.some((f) =>
    f.actions.some((a) => (a.key ?? `${f.resource}:${a.action}`) === key),
  );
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
      enabled[a.action] = set.has(featureGrantKey(def.resource, a.action, catalog));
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
        next.push(featureGrantKey(def.resource, a.action, catalog));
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
