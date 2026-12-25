import type { FieldDefinition } from '@/core/types/customObjects';

const MAX_DEFAULT_COLUMNS = 6;
const LONG_TEXT_MAX_LENGTH = 255;

// Names metadata cannot tell apart from a short, useful text.
const HIDDEN_NAMES = new Set([
  'slug',
  'externalid',
  'imagekeys',
  'images',
  'description',
  'descripcion',
  'shortdescription',
  'longdescription',
  'resumen',
  'detalle',
  'address',
  'direccion',
  'notes',
  'notas',
  'observaciones',
  'comentarios',
]);

const MONEY_CENTS_FIELDS: ReadonlySet<string> = new Set([
  'priceCents',
  'totalCents',
  'unitPriceCents',
]);

/**
 * An amount kept in cents. `costCents` came later and a tenant may have a field of its own with
 * that name: only the platform's says a section.
 */
export function isMoneyCents(field: { apiName: string; section?: FieldDefinition['section'] }): boolean {
  return MONEY_CENTS_FIELDS.has(field.apiName) || (field.apiName === 'costCents' && field.section != null);
}

export function fieldBaseName(apiName: string): string {
  return apiName.replace(/__c$/, '').toLowerCase();
}

/** Identifiers, long texts, notes, images and lists: never picked by default. */
export function isBulkyField(field: FieldDefinition): boolean {
  if (field.kind === 'image' || field.kind === 'array') return true;
  if (HIDDEN_NAMES.has(fieldBaseName(field.apiName))) return true;
  const config = field.config as { maxLength?: number; multiline?: boolean } | null | undefined;
  return (
    field.kind === 'text' &&
    (config?.multiline === true || (config?.maxLength ?? 0) > LONG_TEXT_MAX_LENGTH)
  );
}

// Standard fields that arrived after the lists did: there to be chosen, not added on their own.
const LATER_STANDARD = new Set(
  [
    'deliveryDate', 'deliveryMethod', 'deliveryAddress', 'paymentMethod', 'paymentStatus', 'origin',
    'cancelReason', 'customerType', 'vatCondition', 'city', 'province', 'postalCode', 'costCents',
    'vatRate', 'unit', 'brand', 'barcode',
  ].map((name) => name.toLowerCase()),
);

/** Only a standard field says its section: a tenant's own `brand` is shown like any other. */
export function isLeftOutByDefault(field: FieldDefinition): boolean {
  return isBulkyField(field) || (field.section != null && LATER_STANDARD.has(fieldBaseName(field.apiName)));
}

/** Columns of a list nobody has configured: name, state and the most useful of the rest. */
export function defaultListFields(fields: FieldDefinition[]): FieldDefinition[] {
  const ordered = [...fields].sort((a, b) => a.displayOrder - b.displayOrder);
  const head = [
    ordered.find((f) => fieldBaseName(f.apiName) === 'name'),
    ordered.find((f) => fieldBaseName(f.apiName) === 'status'),
  ].filter((f): f is FieldDefinition => f != null);
  const hasMoney = ordered.some(isMoneyCents);
  const rest = ordered.filter(
    (f) =>
      !head.includes(f) &&
      !isLeftOutByDefault(f) &&
      // The amount already carries its currency code.
      !(hasMoney && fieldBaseName(f.apiName) === 'currency'),
  );

  const room = MAX_DEFAULT_COLUMNS - head.length;
  if (rest.length <= room) return [...head, ...rest];

  const firstText = rest.find((f) => f.kind === 'text');
  const ranked = [
    ...(firstText ? [firstText] : []),
    ...rest.filter((f) => f.kind !== 'text'),
    ...rest.filter((f) => f.kind === 'text' && f !== firstText),
  ];
  const chosen = new Set(ranked.slice(0, room));
  return [...head, ...rest.filter((f) => chosen.has(f))];
}
