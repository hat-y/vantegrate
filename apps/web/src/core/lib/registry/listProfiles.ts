/**
 * What the lists of some objects add to the shared list (sellium-excel). One entry per object:
 * nothing here is a branch in the list itself.
 */

/** A condition a state adds to the list; `alternatives` are tried when the first key is taken. */
export interface StateCondition {
  field: string;
  /** `''` is equality. */
  alternatives: ReadonlyArray<{ op: '' | '__in' | '__lte' | '__lt'; value: string }>;
}

export interface ExtraState {
  id: string;
  label: string;
  /** The background class of its dot. */
  dot?: string;
  /** Offered only to who reads all of these. */
  needs: readonly string[];
  condition?: StateCondition;
  /** The API's own «at or under the minimum». */
  lowStock?: boolean;
}

export interface ListMark {
  text: string;
  tone: 'danger' | 'warning';
}

export interface ListProfile {
  /** The records as a sentence names them. */
  one: string;
  many: string;
  exports: boolean;
  /** `many` can also be brought in from a file. */
  imports?: boolean;
  /** The list has the states of its `status` field as buttons, then `states`. */
  statusStates: boolean;
  states?: readonly ExtraState[];
  /** The record on a phone: the fields of the line under the name, and the main figure. */
  card: { meta: readonly string[]; figure?: string; everyState?: boolean };
  /** The field written under the name while it is not a column of its own. */
  code?: string;
  /** The card on a phone stays the one of any list: the profile is not about it. */
  plainCard?: boolean;
  /** What a cell says instead of its bare value. */
  marks?: Readonly<Record<string, (data: Record<string, unknown>) => ListMark | null>>;
}

/** The server's rule for «stock bajo»: an active product with a minimum, at or under it. */
function stockMark(data: Record<string, unknown>): ListMark | null {
  const { stock, minStock, status } = data;
  if (typeof stock !== 'number') return null;
  if (stock <= 0) return { text: 'Sin stock', tone: 'danger' };
  const active = !status || status === 'activo' || status === 'active';
  return active && typeof minStock === 'number' && minStock > 0 && stock <= minStock
    ? { text: `Quedan ${stock.toLocaleString('es-AR')}`, tone: 'warning' }
    : null;
}

const PROFILES: Readonly<Record<string, ListProfile>> = {
  Product: {
    one: 'producto',
    many: 'productos',
    exports: true,
    imports: true,
    statusStates: true,
    code: 'sku',
    card: { meta: ['sku', 'familyId'], figure: 'priceCents' },
    states: [
      { id: 'low', label: 'Stock bajo', dot: 'bg-status-warning', needs: ['stock', 'minStock'], lowStock: true },
      {
        id: 'out',
        label: 'Sin stock',
        dot: 'bg-status-danger',
        needs: ['stock'],
        condition: {
          field: 'stock',
          alternatives: [
            { op: '__lte', value: '0' },
            { op: '__lt', value: '1' },
          ],
        },
      },
    ],
    marks: { stock: stockMark },
  },
  Category: {
    one: 'categoría',
    many: 'categorías',
    exports: false,
    imports: true,
    statusStates: false,
    card: { meta: [] },
    plainCard: true,
  },
  Customer: {
    one: 'cliente',
    many: 'clientes',
    exports: true,
    imports: true,
    statusStates: true,
    code: 'identificacion',
    card: { meta: ['phone', 'email'] },
  },
  Order: {
    one: 'pedido',
    many: 'pedidos',
    exports: true,
    statusStates: true,
    card: { meta: ['customerId', 'createdAt'], figure: 'total', everyState: true },
  },
};

export function listProfile(objectKey: string): ListProfile | undefined {
  return PROFILES[objectKey];
}

export const EXPORT_GRANT = 'tool.sellium-export:execute';
export const IMPORT_GRANT = 'tool.sellium-import:execute';
