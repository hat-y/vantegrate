/**
 * Object catalog types + static fallbacks for Setup → Configuración de objetos.
 *
 * Live catalog comes from GET /api/setup/object-catalog (object_definitions
 * + field_definitions). Category is a built-in object_definition (resource
 * `categories`); LEGACY_OBJECT_ENTRIES stays empty.
 */

export type ObjectCatalogEntry = {
  resource: string;
  label: string;
  apiName: string | null;
  isSystem: boolean;
};

export type FieldCatalogEntry = {
  resource: string;
  objectLabel: string;
  fieldApiName: string;
  fieldLabel: string;
  /** Why the system owns this field; present only on the fields the person cannot change. */
  lockedReason?: string;
};

export type SetupObjectCatalog = {
  objects: ObjectCatalogEntry[];
  fields: FieldCatalogEntry[];
};

/** Legacy SQL-only resources — empty once Category is a real object_definition. */
export const LEGACY_OBJECT_ENTRIES: ReadonlyArray<{
  resource: string;
  label: string;
  fields: ReadonlyArray<{ apiName: string; label: string }>;
}> = [];

/**
 * Offline / test fallback until the dynamic catalog loads.
 * Matches historic seeded RBAC keys.
 */
export const FALLBACK_OBJECT_CATALOG: ReadonlyArray<ObjectCatalogEntry> = [
  { resource: 'categories', label: 'Categoría', apiName: 'Category', isSystem: true },
  { resource: 'customers', label: 'Cliente', apiName: 'Customer', isSystem: true },
  { resource: 'products', label: 'Producto', apiName: 'Product', isSystem: true },
  { resource: 'orders', label: 'Pedido', apiName: 'Order', isSystem: true },
];

/** @deprecated Prefer FALLBACK_OBJECT_CATALOG or the live catalog. */
export const OBJECT_CATALOG = FALLBACK_OBJECT_CATALOG;

export type ObjectResource = string;

export const OBJECT_ACTIONS = ['read', 'create', 'edit', 'delete'] as const;

export const OBJECT_ACTION_LABELS: Record<(typeof OBJECT_ACTIONS)[number], string> = {
  read: 'Leer',
  create: 'Crear',
  edit: 'Editar',
  delete: 'Eliminar',
};

export const ROLE_LABELS: Record<'admin' | 'operator' | 'viewer', string> = {
  admin: 'Administrador',
  operator: 'Operador',
  viewer: 'Visor',
};

export const ROLE_KEYS = ['admin', 'operator', 'viewer'] as const;

/** Spanish Profile label for assignment tables (falls back to API roleLabel). */
export function profileDisplayLabel(
  roleKey: string,
  roleLabel?: string | null,
): string {
  if ((ROLE_KEYS as readonly string[]).includes(roleKey)) {
    return ROLE_LABELS[roleKey as (typeof ROLE_KEYS)[number]];
  }
  return roleLabel?.trim() || roleKey || '—';
}

/**
 * Second line under a human label (API / resource key).
 * Returns null when the key is just the label lowercased or pluralized —
 * e.g. Category / categories — so Operate tables stay scannable.
 */
export function secondaryApiLine(
  label: string,
  api: string | null | undefined,
): string | null {
  const raw = api?.trim();
  if (!raw) return null;
  const compact = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '');
  const a = compact(label);
  const b = compact(raw);
  if (!a || a === b) return null;
  if (a + 's' === b || b + 's' === a) return null;
  if (a + 'es' === b || b + 'es' === a) return null;
  return raw;
}

/** Drop deleted/system stubs from assignable rosters. */
export function isAssignableUserRow(user: {
  displayName: string;
  email: string;
}): boolean {
  const name = user.displayName.toLowerCase();
  const username = user.email.toLowerCase();
  if (name.includes('(deleted)') || name.includes('system (deleted)')) {
    return false;
  }
  if (username.startsWith('deleted_') || username === 'system') return false;
  return true;
}

export function emptySetupCatalog(): SetupObjectCatalog {
  return {
    objects: [...FALLBACK_OBJECT_CATALOG],
    fields: [],
  };
}
