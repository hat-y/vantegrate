/**
 * Arconte module — contract aliases and the Spanish copy of the closed vocabularies.
 *
 * The DTOs are the `#[typeshare]` types of `vantegrate-core-types`, generated into
 * `@vantegrate/api-types` (AGENTS.md rule 3): nothing is re-declared by hand here. Only types are
 * imported (the package has no runtime entry), so the enums of the contract are compared as text.
 */

import type {
  ArconteAlert,
  ArconteConsoleCounts,
  ArconteConversationDocuments,
  ArconteDocument,
  ArconteDocumentCounts,
  ArconteDocumentLine,
  ArconteDocumentList,
  ArconteDocumentState,
  ArconteDocumentStates,
  ArconteDocumentSummary,
  ArconteInsights,
  ArconteInsightsSlice,
  ArcontePurchasePrice,
  ArcontePurchasePrices,
  ArconteLatestDocument,
  ArconteSettings,
  ArconteUploadFile,
  ArconteUploadResponse,
  ArconteValidationCheck,
  ChatMessageDto,
  ChatMessagePageDto,
} from '@vantegrate/api-types';

export type {
  ArconteAlert,
  ArconteConsoleCounts,
  ArconteConversationDocuments,
  ArconteDocument,
  ArconteDocumentCounts,
  ArconteDocumentLine,
  ArconteDocumentList,
  ArconteDocumentState,
  ArconteDocumentStates,
  ArconteDocumentSummary,
  ArconteInsights,
  ArconteInsightsSlice,
  ArcontePurchasePrice,
  ArcontePurchasePrices,
  ArconteLatestDocument,
  ArconteSettings,
  ArconteUploadFile,
  ArconteUploadResponse,
  ArconteValidationCheck,
  ChatMessageDto,
  ChatMessagePageDto,
};

export type DocumentStatus =
  | 'processing'
  | 'review'
  | 'validated'
  | 'approved'
  | 'exported'
  | 'error'
  | 'voided';

export type DocumentSource = 'upload' | 'whatsapp' | 'email';

export const STATUS_LABEL: Record<DocumentStatus, string> = {
  processing: 'Procesando',
  review: 'Revisión',
  validated: 'Validado',
  approved: 'Aprobado',
  exported: 'Exportado',
  error: 'Error',
  voided: 'Anulado',
};

/** Tone of each status (StatusBadge variants). */
export const STATUS_TONE = {
  processing: 'info',
  review: 'warning',
  validated: 'primary',
  approved: 'success',
  exported: 'neutral',
  error: 'danger',
  voided: 'neutral',
} as const;

export const SOURCE_LABEL: Record<DocumentSource, string> = {
  upload: 'Subida',
  whatsapp: 'WhatsApp',
  email: 'Correo',
};

export const SOURCE_LONG_LABEL: Record<DocumentSource, string> = {
  upload: 'Subida manual',
  whatsapp: 'WhatsApp',
  email: 'Correo',
};

export const DOCUMENT_TYPE_LABEL: Record<string, string> = {
  Factura: 'Factura',
  NotaCredito: 'Nota de crédito',
  NotaDebito: 'Nota de débito',
  Remito: 'Remito',
  OrdenCompra: 'Orden de compra',
  Recibo: 'Recibo',
  Otro: 'Otro',
};

/** Export formats of the menu: the label, the extension and the value the API takes. */
export const EXPORT_FORMATS = [
  { key: 'xlsx', api: 'xlsx', label: 'Excel', ext: '.xlsx' },
  { key: 'csv', api: 'csv', label: 'CSV, separado por comas', ext: '.csv' },
  {
    key: 'csv;',
    api: 'csv-semicolon',
    label: 'CSV para Excel en español, con punto y coma',
    ext: '.csv',
  },
  { key: 'tsv', api: 'tsv', label: 'Texto separado por tabulaciones', ext: '.tsv' },
] as const;

export const PERIODS = [
  { days: 30, label: 'Últimos 30 días' },
  { days: 60, label: 'Últimos 60 días' },
  { days: 90, label: 'Últimos 90 días' },
  { days: 365, label: 'Último año' },
] as const;

/** The periods of the Mesa de entrada: the list can also reach every date (`0`, «Todo»). */
export const ALL_DATES = 0;
export const INBOX_PERIODS = [...PERIODS, { days: ALL_DATES, label: 'Todo' }] as const;

export const DEFAULT_THRESHOLD = 85;
export const DEFAULT_DAYS = 90;

export type Severity = 'OK' | 'WARN' | 'ERROR';

export function severityOf(check: ArconteValidationCheck): Severity {
  return String(check.severity) as Severity;
}

type Reading = Pick<ArconteDocument, 'status' | 'processingStuck'>;

/** A reading the server still expects to finish; the screens poll while there is one. */
export function isReading(doc: Reading): boolean {
  return doc.status === 'processing' && !doc.processingStuck;
}

/** In `processing` past the server's limit: it says so and can be read again. */
export function isStuck(doc: Reading): boolean {
  return doc.status === 'processing' && Boolean(doc.processingStuck);
}

/** The states «Releer» is accepted in by the server. */
export function canBeReread(doc: Reading): boolean {
  return ['review', 'validated', 'error'].includes(doc.status) || isStuck(doc);
}

export const STUCK_COPY = 'La lectura no terminó';
export const REREAD_HINT =
  'Releer reemplaza todos los campos: necesitás el permiso de Releer y de edición sobre todos.';
export const REREAD_OFF = 'Releer está desactivado para tu organización.';

export function alertIsWarning(alert: ArconteAlert): boolean {
  return String(alert.level) === 'warn';
}

export function statusOf(doc: Pick<ArconteDocument, 'status'>): DocumentStatus {
  return doc.status as DocumentStatus;
}

/** The overall confidence of a document as a whole percentage, or `null` when it has none. */
export function confidenceOf(doc: Pick<ArconteDocument, 'confidence'>): number | null {
  if (doc.confidence === undefined || doc.confidence === null || doc.confidence === '') return null;
  const n = Number(doc.confidence);
  return Number.isFinite(n) ? Math.round(n) : null;
}

/** Per-field confidence (0..100) by API field name. */
export function fieldConfidenceOf(doc: Pick<ArconteDocument, 'fieldConfidence'>): Record<string, number> {
  const raw = doc.fieldConfidence;
  const out: Record<string, number> = {};
  if (raw && typeof raw === 'object') {
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      if (typeof v === 'number' && Number.isFinite(v)) out[k] = v;
    }
  }
  return out;
}
