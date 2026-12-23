/**
 * Fields a person types only when the record is new; afterwards they change through their own
 * action. Outside the entity boundary, which names no object.
 */
const LOCKED_AFTER_CREATE: Readonly<Record<string, ReadonlySet<string>>> = {
  // «Ajustar stock» (core/modules/stock).
  Product: new Set(['stock']),
};

export function isTypedOnlyOnCreate(objectKey: string, fieldApiName: string): boolean {
  return LOCKED_AFTER_CREATE[objectKey]?.has(fieldApiName) ?? false;
}
