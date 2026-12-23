import type { FieldDefinition } from '@/core/types/customObjects';
import { MONEY_CENTS_FIELDS, fieldBaseName, isBulkyField } from './defaultListColumns';

/**
 * The layout of a record page: the standard, plus one entry per object that differs from it.
 */

export type RecordIconName = 'order' | 'product' | 'customer' | 'document' | 'record';

/** One key field of the header: a field of the object, or a value the record page already has. */
export type RecordKey =
  | { source: 'field'; apiName: string }
  | { source: 'orderTotal' }
  | { source: 'orderLines' }
  | { source: 'createdAt' };

export interface RecordLayout {
  icon: RecordIconName;
  /** Without it, the standard key fields. */
  keys?: readonly RecordKey[];
  /** Labels the header uses instead of the field's own. */
  labels?: Readonly<Record<string, string>>;
}

export const STANDARD_LAYOUT: RecordLayout = { icon: 'record' };

const field = (apiName: string): RecordKey => ({ source: 'field', apiName });

const OBJECT_LAYOUTS: Readonly<Record<string, RecordLayout>> = {
  Order: {
    icon: 'order',
    keys: [
      field('customerId'),
      { source: 'orderTotal' },
      { source: 'orderLines' },
      { source: 'createdAt' },
    ],
  },
  Product: {
    icon: 'product',
    keys: ['priceCents', 'stock', 'minStock', 'sku', 'familyId'].map(field),
  },
  Customer: { icon: 'customer', labels: { email: 'Correo', phone: 'Teléfono' } },
};

/** Arconte documents are not records of an object, so their keys are their own. */
export const DOCUMENT_LAYOUT = {
  icon: 'document',
  typeLabel: 'Documento',
  keys: ['supplier', 'voucher', 'total', 'issueDate', 'confidence'],
} as const;

export function recordLayoutFor(objectKey: string): RecordLayout {
  return OBJECT_LAYOUTS[objectKey] ?? STANDARD_LAYOUT;
}

const MAX_KEY_FIELDS = 5;

/**
 * The first five useful fields, by the rule of the default list columns; the name is the title and
 * the status is the path. `fields` are the ones the person can read.
 */
export function standardKeyFields(fields: readonly FieldDefinition[]): FieldDefinition[] {
  const hasMoney = fields.some((f) => MONEY_CENTS_FIELDS.has(f.apiName));
  return [...fields]
    .sort((a, b) => a.displayOrder - b.displayOrder)
    .filter((f) => {
      const name = fieldBaseName(f.apiName);
      return (
        f.isActive !== false &&
        name !== 'name' &&
        name !== 'status' &&
        !(hasMoney && name === 'currency') &&
        !isBulkyField(f)
      );
    })
    .slice(0, MAX_KEY_FIELDS);
}
