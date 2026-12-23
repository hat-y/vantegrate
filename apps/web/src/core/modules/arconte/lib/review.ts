/**
 * Review model: the form of a document as text (what the person types), its comparison with the
 * saved document (dirty fields), the live reconciliation of the amounts and the PATCH payload.
 * Pure functions; the validation itself stays on the server (this only mirrors the TOTALS check
 * live, with the same tolerance, so the person sees the difference while typing).
 */

import {
  fieldConfidenceOf,
  severityOf,
  type ArconteDocument,
  type ArconteDocumentLine,
  type ArconteValidationCheck,
} from './contract';
import { dmyToIso, formatNumber, isoToDmy, parseAmount, round2 } from './format';

export type FieldKind = 'text' | 'select' | 'date' | 'money' | 'bool';

export interface FieldDef {
  /** API name (PATCH member, `fieldConfidence` key, validation `field`). */
  api: keyof ArconteDocument & string;
  label: string;
  /** Short name used in "Ir al campo" buttons and messages. */
  short?: string;
  kind: FieldKind;
  mono?: boolean;
  required?: boolean;
}

export const FIELDS: Record<string, FieldDef> = {
  documentType: { api: 'documentType', label: 'Tipo de documento', kind: 'select' },
  letter: { api: 'letter', label: 'Letra', kind: 'text', mono: true },
  pointOfSale: { api: 'pointOfSale', label: 'Punto de venta', kind: 'text', mono: true },
  documentNumber: { api: 'documentNumber', label: 'Número', kind: 'text', mono: true, required: true },
  issueDate: { api: 'issueDate', label: 'Fecha de emisión', kind: 'date', required: true },
  dueDate: { api: 'dueDate', label: 'Vencimiento', kind: 'date' },
  paymentTerms: { api: 'paymentTerms', label: 'Condición de pago', kind: 'text' },
  currency: { api: 'currency', label: 'Moneda', kind: 'text' },
  supplierName: { api: 'supplierName', label: 'Proveedor', kind: 'text', required: true },
  supplierTaxId: {
    api: 'supplierTaxId',
    label: 'CUIT del proveedor',
    short: 'CUIT del proveedor',
    kind: 'text',
    mono: true,
    required: true,
  },
  supplierForeign: { api: 'supplierForeign', label: 'Proveedor del exterior', kind: 'bool' },
  buyerName: { api: 'buyerName', label: 'Cliente', kind: 'text' },
  buyerTaxId: { api: 'buyerTaxId', label: 'CUIT del cliente', kind: 'text', mono: true },
  netAmount: { api: 'netAmount', label: 'Neto gravado', kind: 'money' },
  nonTaxedAmount: { api: 'nonTaxedAmount', label: 'No gravado / exento', kind: 'money' },
  vatAmount: { api: 'vatAmount', label: 'IVA', kind: 'money' },
  perceptionsAmount: {
    api: 'perceptionsAmount',
    label: 'Otros impuestos y percepciones',
    short: 'Otros impuestos',
    kind: 'money',
  },
  totalAmount: { api: 'totalAmount', label: 'Total leído', short: 'Total', kind: 'money', required: true },
  cae: { api: 'cae', label: 'CAE', kind: 'text', mono: true },
  caeDueDate: { api: 'caeDueDate', label: 'Vencimiento del CAE', kind: 'date' },
};

export type FieldKey = keyof typeof FIELDS;
export const FIELD_KEYS = Object.keys(FIELDS) as FieldKey[];

export function labelOf(key: string, foreign = false): string {
  if (key === 'supplierTaxId' && foreign) return 'Identificación fiscal del exterior';
  return FIELDS[key]?.label ?? key;
}

export function shortOf(key: string): string {
  const f = FIELDS[key];
  return f ? (f.short ?? f.label) : key;
}

/** What the form shows for a field of the saved document. */
export function baselineText(doc: ArconteDocument, key: FieldKey): string {
  const def = FIELDS[key];
  const raw = doc[def.api as keyof ArconteDocument] as unknown;
  if (def.kind === 'bool') return raw ? 'true' : '';
  if (raw === undefined || raw === null || raw === '') return '';
  if (def.kind === 'date') return isoToDmy(String(raw));
  if (def.kind === 'money') return formatNumber(String(raw), 2, 2);
  return String(raw);
}

/** The text of a field: the person's edit when there is one, else the saved value. */
export type Draft = Partial<Record<FieldKey, string>>;

export function textOf(doc: ArconteDocument, draft: Draft, key: FieldKey): string {
  return draft[key] ?? baselineText(doc, key);
}

function sameValue(def: FieldDef, a: string, b: string): boolean {
  if (def.kind === 'money') {
    const x = parseAmount(a);
    const y = parseAmount(b);
    return x === y || (x !== null && y !== null && round2(x) === round2(y));
  }
  if (def.kind === 'bool') return (a === 'true') === (b === 'true');
  return a.trim() === b.trim();
}

/** The fields whose text differs from the saved document. */
export function changedFields(doc: ArconteDocument, draft: Draft): FieldKey[] {
  return FIELD_KEYS.filter((k) => {
    const edit = draft[k];
    return edit !== undefined && !sameValue(FIELDS[k], edit, baselineText(doc, k));
  });
}

/** An unfinished or impossible date (`02/0`, `31/02/2026`). */
export function invalidDates(doc: ArconteDocument, draft: Draft): FieldKey[] {
  return FIELD_KEYS.filter((k) => {
    if (FIELDS[k].kind !== 'date') return false;
    const text = textOf(doc, draft, k);
    return text !== '' && dmyToIso(text) === null;
  });
}

/** An amount typed with something that is not a number. */
export function invalidAmounts(doc: ArconteDocument, draft: Draft): FieldKey[] {
  return FIELD_KEYS.filter((k) => {
    if (FIELDS[k].kind !== 'money') return false;
    const text = textOf(doc, draft, k);
    return text.trim() !== '' && parseAmount(text) === null;
  });
}

// ── Lines ───────────────────────────────────────────────────────────────────────────────────

export interface LineDraft {
  /** Local identity (stable while editing). */
  uid: number;
  code: string;
  description: string;
  quantity: string;
  unit: string;
  unitPrice: string;
  vatRate: string;
  amount: string;
}

export const LINE_FIELDS = ['code', 'description', 'quantity', 'unit', 'unitPrice', 'vatRate', 'amount'] as const;
export type LineField = (typeof LINE_FIELDS)[number];

function lineText(line: ArconteDocumentLine, f: LineField): string {
  const raw = line[f];
  if (raw === undefined || raw === null || raw === '') return '';
  if (f === 'quantity' || f === 'unitPrice') return formatNumber(raw, 2, 4);
  if (f === 'vatRate' || f === 'amount') return formatNumber(raw, 2, 2);
  return String(raw);
}

export function linesFromDoc(doc: ArconteDocument): LineDraft[] {
  return (doc.lines ?? []).map((l, i) => ({
    uid: i + 1,
    code: lineText(l, 'code'),
    description: lineText(l, 'description'),
    quantity: lineText(l, 'quantity'),
    unit: lineText(l, 'unit'),
    unitPrice: lineText(l, 'unitPrice'),
    vatRate: lineText(l, 'vatRate'),
    amount: lineText(l, 'amount'),
  }));
}

export function linesChanged(saved: LineDraft[], edited: LineDraft[] | null): boolean {
  if (edited === null) return false;
  if (saved.length !== edited.length) return true;
  const num = (s: string) => {
    const n = parseAmount(s);
    return n === null ? null : round2(n * 10000) / 10000;
  };
  return saved.some((s, i) => {
    const e = edited[i];
    return (
      s.code.trim() !== e.code.trim() ||
      s.description.trim() !== e.description.trim() ||
      s.unit.trim() !== e.unit.trim() ||
      num(s.quantity) !== num(e.quantity) ||
      num(s.unitPrice) !== num(e.unitPrice) ||
      num(s.vatRate) !== num(e.vatRate) ||
      num(s.amount) !== num(e.amount)
    );
  });
}

export function sumLines(lines: LineDraft[]): number {
  return round2(lines.reduce((a, l) => a + (parseAmount(l.amount) ?? 0), 0));
}

/** The VAT of the lines by rate (only lines with a rate and an amount), highest rate first. */
export function vatByRate(lines: LineDraft[]): [number, number][] {
  const m = new Map<number, number>();
  for (const l of lines) {
    const rate = parseAmount(l.vatRate);
    const amount = parseAmount(l.amount);
    if (rate === null || !amount) continue;
    m.set(rate, (m.get(rate) ?? 0) + (amount * rate) / 100);
  }
  return [...m].sort((a, b) => b[0] - a[0]).map(([r, v]) => [r, round2(v)]);
}

// ── Reconciliation ─────────────────────────────────────────────────────────────────────────

export interface Reconciliation {
  calculated: number;
  /** The document breaks its amounts down (net or non-taxed present), so there is something to add up. */
  applies: boolean;
  /** `total - calculated`; `null` without a total. */
  difference: number | null;
  /** Same tolerance as the API: one peso or 0.05 % of the total, whichever is larger. */
  bad: boolean;
}

export function reconcile(amounts: {
  net: number | null;
  nonTaxed: number | null;
  vat: number | null;
  other: number | null;
  total: number | null;
}): Reconciliation {
  const calculated = round2((amounts.net ?? 0) + (amounts.nonTaxed ?? 0) + (amounts.vat ?? 0) + (amounts.other ?? 0));
  const applies = amounts.net !== null || amounts.nonTaxed !== null;
  const difference = amounts.total === null ? null : round2(amounts.total - calculated);
  const tolerance = Math.max(1, Math.abs(amounts.total ?? 0) * 0.0005);
  return {
    calculated,
    applies,
    difference,
    bad: applies && difference !== null && Math.abs(difference) > tolerance + 1e-9,
  };
}

export function reconciliationOf(doc: ArconteDocument, draft: Draft): Reconciliation {
  const n = (k: FieldKey) => parseAmount(textOf(doc, draft, k));
  return reconcile({
    net: n('netAmount'),
    nonTaxed: n('nonTaxedAmount'),
    vat: n('vatAmount'),
    other: n('perceptionsAmount'),
    total: n('totalAmount'),
  });
}

// ── Messages under the fields ──────────────────────────────────────────────────────────────

export interface FieldMessage {
  level: 'error' | 'warn';
  text: string;
}

const REQUIRED_KEYS: FieldKey[] = ['supplierName', 'supplierTaxId', 'documentNumber', 'issueDate', 'totalAmount', 'currency'];

/** The currency is required of invoices only, like the API does. */
const INVOICE_TYPES = new Set(['Factura', 'NotaCredito', 'NotaDebito']);

function required(doc: ArconteDocument, key: FieldKey): boolean {
  if (key === 'supplierTaxId') return !doc.supplierForeign;
  if (key === 'currency') return INVOICE_TYPES.has(doc.documentType ?? '');
  return true;
}

function isBlank(doc: ArconteDocument, key: FieldKey): boolean {
  return baselineText(doc, key).trim() === '';
}

/**
 * Messages of the last validation by field. A field the person has edited since is left out (its
 * message is stale until the next save). `TOTALS` is shown live from the amounts, not from here.
 */
export function savedFieldMessages(
  doc: ArconteDocument,
  checks: ArconteValidationCheck[],
  edited: ReadonlySet<string>,
): Record<string, FieldMessage> {
  const out: Record<string, FieldMessage> = {};
  const put = (key: string, m: FieldMessage) => {
    if (edited.has(key)) return;
    if (!out[key] || m.level === 'error') out[key] = m;
  };
  for (const c of checks) {
    const sev = severityOf(c);
    if (sev === 'OK' || c.code === 'TOTALS' || c.code === 'CONFIDENCE') continue;
    const level = sev === 'ERROR' ? 'error' : 'warn';
    if (c.code === 'REQUIRED') {
      for (const k of REQUIRED_KEYS) {
        if (required(doc, k) && isBlank(doc, k)) put(k, { level, text: 'Dato obligatorio sin completar.' });
      }
      continue;
    }
    if (c.field && FIELDS[c.field]) put(c.field, { level, text: c.message });
  }
  return out;
}

/** The first field `REQUIRED` points at, for "Ir al campo" (the check itself carries none). */
export function firstMissingRequired(doc: ArconteDocument, canRead: (key: string) => boolean = () => true): FieldKey | null {
  for (const k of REQUIRED_KEYS) {
    if (!canRead(k)) continue;
    if (required(doc, k) && isBlank(doc, k)) return k;
  }
  return null;
}

/** Fields read below the confidence threshold that nobody has corrected, lowest first. */
export function lowConfidenceFields(doc: ArconteDocument, draft: Draft, threshold: number): FieldKey[] {
  const conf = fieldConfidenceOf(doc);
  const touched = new Set<string>([...(doc.correctedFields ?? []), ...changedFields(doc, draft)]);
  return FIELD_KEYS.filter((k) => {
    const c = conf[k];
    return c !== undefined && c < threshold && !touched.has(k) && textOf(doc, draft, k).trim() !== '';
  }).sort((a, b) => conf[a] - conf[b]);
}

// ── PATCH ───────────────────────────────────────────────────────────────────────────────────

function decimal(n: number, places: number): string {
  return n.toFixed(places);
}

function lineNumber(text: string, places: number): string | null {
  const n = parseAmount(text);
  return n === null ? null : decimal(n, places);
}

export function linesPayload(lines: LineDraft[]) {
  return lines.map((l) => ({
    code: l.code.trim() || null,
    description: l.description.trim() || null,
    quantity: lineNumber(l.quantity, 4),
    unit: l.unit.trim() || null,
    unitPrice: lineNumber(l.unitPrice, 4),
    vatRate: lineNumber(l.vatRate, 2),
    amount: lineNumber(l.amount, 2),
  }));
}

/** The PATCH body: only what changed. Dates go as ISO, amounts as decimal text. */
export function patchPayload(
  doc: ArconteDocument,
  draft: Draft,
  lines: LineDraft[] | null,
  savedLines: LineDraft[],
): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  for (const k of changedFields(doc, draft)) {
    const def = FIELDS[k];
    const text = (draft[k] ?? '').trim();
    if (def.kind === 'bool') body[def.api] = text === 'true';
    else if (def.kind === 'date') body[def.api] = text ? dmyToIso(text) : null;
    else if (def.kind === 'money') body[def.api] = text ? decimal(parseAmount(text) ?? 0, 2) : null;
    else body[def.api] = text || null;
  }
  if (lines && linesChanged(savedLines, lines)) body.lines = linesPayload(lines);
  return body;
}
