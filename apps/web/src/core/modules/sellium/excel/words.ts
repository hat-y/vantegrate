export type ImportObject = 'Product' | 'Customer';

export const WORDS: Record<ImportObject, { many: string; one: string; slug: string; code: string; resource: string }> = {
  Product: { many: 'productos', one: 'producto', slug: 'products', code: 'sku', resource: 'products' },
  Customer: { many: 'clientes', one: 'cliente', slug: 'customers', code: 'identificacion', resource: 'customers' },
};

export const count = (n: number) => n.toLocaleString('es-AR');

/** The name of a field as who sells reads it: «SKU» alone says little. */
export const targetLabel = (target: { key: string; label: string }) =>
  target.key === 'sku' ? 'Código (SKU)' : target.label;

/** «1 fila», «3 filas». */
export const counted = (n: number, one: string, many: string) => `${count(n)} ${n === 1 ? one : many}`;
