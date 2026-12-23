import Link from 'next/link';
import type { FieldDefinition, RecordEnvelope } from '@/core/types/customObjects';
import { displayFieldLabel } from '@/core/lib/registry/entityLabels';
import { resolveLookupTarget } from '@/core/lib/registry/lookupTarget';
import { resolveEntitySlug } from '@/core/lib/registry/discoverRelatedLists';
import { labelForPicklistValue } from '@/core/lib/registry/picklistLabels';
import { asLookupIds } from '@/core/lib/registry/relatedListValues';
import { MONEY_CENTS_FIELDS } from '@/core/lib/registry/defaultListColumns';
import { formatMoney } from '@/core/modules/arconte/lib/format';
import {
  standardKeyFields,
  type RecordKey,
  type RecordLayout,
} from '@/core/lib/registry/recordLayouts';
import FieldView from './FieldView';
import type { RecordHeaderKey } from './RecordHeader';

type Labels = Record<string, Array<{ value: string; label: string }>>;

export interface RecordKeysInput {
  layout: RecordLayout;
  /** The fields of the object. */
  fields: FieldDefinition[];
  canRead: (apiName: string) => boolean;
  record: RecordEnvelope;
  data: Record<string, unknown>;
  lookupOptions?: Labels;
  lookupLabels?: Record<string, Record<string, string>>;
}

const EMPTY = '—';

const DAY = new Intl.DateTimeFormat('es-AR', {
  timeZone: 'America/Argentina/Buenos_Aires',
  day: 'numeric',
  month: 'numeric',
  year: 'numeric',
});

/** Cents as the documents write money; without a known currency, only the number. */
function money(cents: unknown, currency: unknown): string {
  const amount = Number(cents) / 100;
  return formatMoney(amount, typeof currency === 'string' ? currency : '');
}

/** A value as the detail writes it, whole: the header neither cuts nor breaks words. */
function fieldValue(field: FieldDefinition, input: RecordKeysInput) {
  const value = input.data[field.apiName];
  if (value == null || value === '') return EMPTY;
  if (MONEY_CENTS_FIELDS.has(field.apiName) && Number.isFinite(Number(value))) {
    return money(value, input.canRead('currency') ? input.data.currency : undefined);
  }
  const options = input.lookupOptions?.[field.apiName];
  if (field.kind === 'lookup' || options) {
    const target = resolveLookupTarget(field);
    const slug = target ? resolveEntitySlug({ apiName: target }) : null;
    return asLookupIds(value).map((id) => {
      const label =
        input.lookupLabels?.[field.apiName]?.[id] ?? options?.find((o) => o.value === id)?.label;
      // Without its name the record is not shown by its identifier.
      if (!label || label === id) return <span key={id}>No disponible</span>;
      return slug ? (
        <Link
          key={id}
          href={`/sellium/${slug}/${id}`}
          className="inline-flex min-h-11 items-center text-primary hover:underline sm:min-h-0"
        >
          {label}
        </Link>
      ) : (
        <span key={id}>{label}</span>
      );
    });
  }
  if (field.kind === 'picklist') return labelForPicklistValue(field, value);
  if (field.kind === 'text') return String(value);
  if (field.kind === 'link') {
    return (
      <a
        href={String(value)}
        target="_blank"
        rel="noopener noreferrer"
        className="break-all text-primary underline"
      >
        {String(value)}
      </a>
    );
  }
  return <FieldView field={field} value={value} />;
}

function keyOf(key: RecordKey, input: RecordKeysInput): RecordHeaderKey | null {
  const { data, record } = input;
  switch (key.source) {
    case 'field': {
      const field = input.fields.find((f) => f.apiName === key.apiName);
      if (!field || !input.canRead(field.apiName)) return null;
      return {
        id: field.apiName,
        label: input.layout.labels?.[field.apiName] ?? displayFieldLabel(field),
        value: fieldValue(field, input),
      };
    }
    case 'orderTotal':
      return {
        id: key.source,
        label: 'Total',
        // The record does not say its currency yet, and guessing one could be wrong.
        value: typeof data.totalCents === 'number' ? money(data.totalCents, undefined) : EMPTY,
      };
    case 'orderLines':
      return {
        id: key.source,
        label: 'Productos',
        value: Array.isArray(data.items) ? String(data.items.length) : EMPTY,
      };
    case 'createdAt': {
      const date = new Date(record.createdAt);
      return {
        id: key.source,
        label: 'Fecha',
        value: Number.isNaN(date.getTime()) ? EMPTY : DAY.format(date),
      };
    }
  }
}

/** The key fields of a record; one the person cannot read is left out. */
export function recordKeys(input: RecordKeysInput): RecordHeaderKey[] {
  const keys =
    input.layout.keys ??
    standardKeyFields(input.fields.filter((f) => input.canRead(f.apiName))).map(
      (f): RecordKey => ({ source: 'field', apiName: f.apiName }),
    );
  return keys.map((key) => keyOf(key, input)).filter((k): k is RecordHeaderKey => k !== null);
}
