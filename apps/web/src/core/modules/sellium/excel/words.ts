export type ImportObject = 'Product' | 'Customer';

export const WORDS: Record<ImportObject, { many: string; one: string; slug: string; code: string; resource: string }> = {
  Product: { many: 'productos', one: 'producto', slug: 'products', code: 'sku', resource: 'products' },
  Customer: { many: 'clientes', one: 'cliente', slug: 'customers', code: 'identificacion', resource: 'customers' },
};

export const count = (n: number) => n.toLocaleString('es-AR');

/** «1 fila», «3 filas». */
export const counted = (n: number, one: string, many: string) => `${count(n)} ${n === 1 ? one : many}`;
