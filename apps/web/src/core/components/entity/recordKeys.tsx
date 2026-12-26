import Link from 'next/link';
import type { OrderCurrencyTotalDto } from '@vantegrate/api-types';
import type { FieldDefinition, RecordEnvelope } from '@/core/types/customObjects';
import { displayFieldLabel } from '@/core/lib/registry/entityLabels';
import { resolveLookupTarget } from '@/core/lib/registry/lookupTarget';
import { resolveEntitySlug } from '@/core/lib/registry/discoverRelatedLists';
import { labelForPicklistValue } from '@/core/lib/registry/picklistLabels';
import { asLookupIds } from '@/core/lib/registry/relatedListValues';
import { isMoneyCents } from '@/core/lib/registry/defaultListColumns';
import { formatMoney } from '@/core/modules/arconte/lib/format';
import { formatCents } from '@/core/lib/money';
import { objectHasRecordPage } from '@/core/lib/registry/recordPages';
import type { LookupOption } from '@/core/components/forms/lookupOptions';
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

/** One total per currency of the lines; without them, the number the record holds. */
function orderTotal(data: Record<string, unknown>) {
  const totals = Array.isArray(data.totals) ? (data.totals as OrderCurrencyTotalDto[]) : [];
  if (totals.length > 0) {
    return totals.map((t) => (
      <span key={t.currency} className="block">
        {formatCents(t.totalCents, t.currency)}
      </span>
    ));
  }
  return typeof data.totalCents === 'number' ? money(data.totalCents, data.currency) : EMPTY;
}

/** A value as the detail writes it, whole: the header neither cuts nor breaks words. */
function fieldValue(field: FieldDefinition, input: RecordKeysInput) {
  const value = input.data[field.apiName];
  if (value == null || value === '') return EMPTY;
  if (isMoneyCents(field) && Number.isFinite(Number(value))) {
    return money(value, input.canRead('currency') ? input.data.currency : undefined);
  }
  const options = input.lookupOptions?.[field.apiName];
  if (field.kind === 'lookup' || options) {
    const target = resolveLookupTarget(field);
    const slug =
      target && objectHasRecordPage(target) ? resolveEntitySlug({ apiName: target }) : null;
    return asLookupIds(value).map((id) => {
      const option = options?.find((o) => o.value === id) as LookupOption | undefined;
      const name =
        input.lookupLabels?.[field.apiName]?.[id] ??
        (option?.unresolved ? undefined : option?.label);
      // Without its name the record is neither a link nor shown by its identifier.
      if (!name || name === id) {
        return <span key={id}>{option?.unresolved ? option.label : 'No disponible'}</span>;
      }
      return slug ? (
        <Link
          key={id}
          href={`/sellium/${slug}/${id}`}
          // 44 px to touch on a phone without moving the text off the line of the other values.
          className="relative text-primary hover:underline before:absolute before:inset-x-0 before:-inset-y-3 sm:before:hidden"
        >
          {name}
        </Link>
      ) : (
        <span key={id}>{name}</span>
      );
    });
  }
  if (field.kind === 'picklist') return labelForPicklistValue(field, value);
  if (field.kind === 'text') {
    const text = String(value);
    // An address breaks after the «@» before anywhere else.
    const at = text.indexOf('@') + 1;
    return at > 0 ? (
      <>
        {text.slice(0, at)}
        <wbr />
        {text.slice(at)}
      </>
    ) : (
      text
    );
  }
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
      const value = fieldValue(field, input);
      const raw = String(input.data[field.apiName] ?? '');
      return {
        id: field.apiName,
        label: input.layout.labels?.[field.apiName] ?? displayFieldLabel(field),
        value,
        empty: value === EMPTY,
        wide: field.kind === 'link' || (field.kind === 'text' && (raw.includes('@') || raw.length > 18)),
      };
    }
    case 'orderTotal':
      return { id: key.source, label: 'Total', value: orderTotal(data) };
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
