export type ImportObject = 'Product' | 'Customer' | 'Category';

export interface ImportWords {
  many: string;
  one: string;
  slug: string;
  /** The field a row is shown by besides its name; a category has none. */
  code: string | null;
  resource: string;
  feminine?: boolean;
}

export const WORDS: Record<ImportObject, ImportWords> = {
  Product: { many: 'productos', one: 'producto', slug: 'products', code: 'sku', resource: 'products' },
  Customer: { many: 'clientes', one: 'cliente', slug: 'customers', code: 'identificacion', resource: 'customers' },
  Category: { many: 'categorías', one: 'categoría', slug: 'categories', code: null, resource: 'categories', feminine: true },
};

/** The form of a word that agrees with the object: «nuevos», «nuevas». */
export const agree = (words: ImportWords, masculine: string, feminine: string) => (words.feminine ? feminine : masculine);

export const count = (n: number) => n.toLocaleString('es-AR');

/** The name of a field as who sells reads it: «SKU» alone says little. */
export const targetLabel = (target: { key: string; label: string }) =>
  target.key === 'sku' ? 'Código (SKU)' : target.label;

/** «1 fila», «3 filas». */
export const counted = (n: number, one: string, many: string) => `${count(n)} ${n === 1 ? one : many}`;
