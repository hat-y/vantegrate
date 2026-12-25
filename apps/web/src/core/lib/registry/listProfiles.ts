/**
 * What the lists of some objects add to the shared list (sellium-excel). One entry per object:
 * nothing here is a branch in the list itself.
 */

export interface ListProfile {
  /** The records as a sentence names them. */
  one: string;
  many: string;
  exports: boolean;
  /** `many` can also be brought in from a file. */
  imports?: boolean;
}

const PROFILES: Readonly<Record<string, ListProfile>> = {
  Product: { one: 'producto', many: 'productos', exports: true, imports: true },
  Customer: { one: 'cliente', many: 'clientes', exports: true, imports: true },
  Order: { one: 'pedido', many: 'pedidos', exports: true },
};

export function listProfile(objectKey: string): ListProfile | undefined {
  return PROFILES[objectKey];
}

export const EXPORT_GRANT = 'tool.sellium-export:execute';
export const IMPORT_GRANT = 'tool.sellium-import:execute';
