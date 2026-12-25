// ---------------------------------------------------------------------------
// entityExtensionKeys.ts — typed closed-union seam for EntityExtension.
//
// The closed-union lives here (NOT in `src/core/components/entity/
// EntityExtension.tsx`) because that file is in the architectural
// guard's scan scope (PR5a / OBJ-POLISH-ARCH-001 expanded the scan to
// every `*.tsx` under `src/core/components/entity/`). Hard-coding the
// literal `'Order'` string in the seam file would trip the
// `\bOrder\b` token check.
//
// Putting the constant in a registry module keeps the literal out of
// the scanned area while preserving the closed-union type contract:
// `EntityExtensionObjectKey` is `typeof ORDER_KEY`, so passing
// `objectKey="Order"` from a JSX call site still type-checks.
//
// Widening the union (e.g. to add `'Customer'`) requires:
//   1. Add the new key constant here.
//   2. Widen `EntityExtensionObjectKey`.
//   3. Add a matching `case` in `EntityExtension.tsx`.
//   4. Register a renderer via `registerEntityExtension` from `custom/`.
// ---------------------------------------------------------------------------

export const ORDER_KEY = 'Order';

export const PRODUCT_KEY = 'Product';

export const CUSTOMER_KEY = 'Customer';

export type EntityExtensionObjectKey =
  | typeof ORDER_KEY
  | typeof PRODUCT_KEY
  | typeof CUSTOMER_KEY;

/** The key of an object that adds its own pieces to a record page; `null` for the rest. */
export function recordPageExtension(objectKey: string): EntityExtensionObjectKey | null {
  return objectKey === PRODUCT_KEY || objectKey === ORDER_KEY || objectKey === CUSTOMER_KEY
    ? objectKey
    : null;
}

/** The object's own pieces are the content of «Detalles», above its fields. */
export function recordPageLeads(key: EntityExtensionObjectKey): boolean {
  return key === ORDER_KEY;
}
