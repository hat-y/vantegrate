/**
 * Pure model of the Arconte mode of the chat console (T11/T13, L11, L19): the Arconte views of the
 * bar, the Spanish copy of a document status, the filters sent to the chat list (`scope=arconte`),
 * the chip of a row and where the card of a document goes in a thread (right after the message
 * that carried it).
 */

import type { ArconteConsoleCounts, ArconteDocument } from './contract';

export type ConsoleViewKey = 'all' | 'review' | 'error' | 'approved' | 'mine' | 'exported';

export const CONSOLE_VIEWS: { key: ConsoleViewKey; label: string }[] = [
  { key: 'all', label: 'Todas con documentos' },
  { key: 'review', label: 'Para revisar' },
  { key: 'error', label: 'Con error' },
  { key: 'approved', label: 'Listas para exportar' },
  { key: 'mine', label: 'Mías' },
  { key: 'exported', label: 'Exportadas' },
];

export const CONSOLE_VIEW_NAMES: readonly string[] = CONSOLE_VIEWS.map((view) => view.key);

/** The count of a view in the bar (the API names them like the view keys). */
export function viewCount(name: ConsoleViewKey, counts: ArconteConsoleCounts): number {
  return counts[name];
}

/** Status of a document as the console says it ("En revisión", not the table's "Revisión"). */
export const CONSOLE_STATUS_LABEL: Record<string, string> = {
  processing: 'Procesando',
  review: 'En revisión',
  validated: 'Validado',
  approved: 'Aprobado',
  exported: 'Exportado',
  error: 'Con error',
  voided: 'Anulado',
};

export const CONSOLE_STATUS_TONE: Record<string, 'info' | 'warning' | 'primary' | 'success' | 'neutral' | 'danger'> = {
  processing: 'info',
  review: 'warning',
  validated: 'primary',
  approved: 'success',
  exported: 'neutral',
  error: 'danger',
  voided: 'neutral',
};

export const CHANNEL_FILTERS = [
  { value: 'Whatsapp', label: 'WhatsApp' },
  { value: 'Email', label: 'Correo' },
  { value: 'Web', label: 'Web' },
  { value: 'Instagram', label: 'Instagram' },
  { value: 'TikTok', label: 'TikTok' },
] as const;

export const STATUS_FILTERS = ['processing', 'review', 'validated', 'approved', 'exported', 'error', 'voided'] as const;

export function statusLabel(status: string): string {
  return CONSOLE_STATUS_LABEL[status] ?? status;
}

/** `ARC-000147 · En revisión`: the chip of a row. */
export function chipText(latest: { code: string; status: string }): string {
  return `${latest.code} · ${statusLabel(latest.status)}`;
}

/** The filters of the list besides the view (the bar's Canal, Estado and Proveedor). */
export interface ArconteFilters {
  canal: string;
  estado: string;
  proveedor: string;
}

export const NO_FILTERS: ArconteFilters = { canal: '', estado: '', proveedor: '' };

/** How many filters are on (the badge of "Filtros"). */
export function activeFilterCount(f: ArconteFilters): number {
  return [f.canal, f.estado, f.proveedor.trim()].filter(Boolean).length;
}

/**
 * The query of the chat list in Arconte mode: `scope=arconte`, plus `view` (the default view is
 * left out), `channel`, `estado` and `proveedor` when they are on.
 */
export function arconteListParams(view: ConsoleViewKey, f: ArconteFilters): Record<string, string> {
  const q: Record<string, string> = { scope: 'arconte' };
  if (view !== 'all') q.view = view;
  if (f.canal) q.channel = f.canal;
  if (f.estado) q.estado = f.estado;
  if (f.proveedor.trim()) q.proveedor = f.proveedor.trim();
  return q;
}

/** The message a document came in: its `sourceReference` is `<conversation id>:<message id>`. */
export function sourceMessageId(doc: ArconteDocument): string | null {
  const ref = doc.sourceReference;
  if (!ref) return null;
  const id = ref.split(':')[1];
  return id || null;
}

export interface ThreadCards {
  /** Cards to show right after the message of each id. */
  byMessage: Map<string, ArconteDocument[]>;
  /** Cards whose message is not in the loaded page (older than it): they close the thread. */
  loose: ArconteDocument[];
}

/** Where each document's card goes among the loaded `messageIds` (documents come oldest first). */
export function threadCards(messageIds: string[], documents: ArconteDocument[]): ThreadCards {
  const known = new Set(messageIds);
  const byMessage = new Map<string, ArconteDocument[]>();
  const loose: ArconteDocument[] = [];
  for (const d of documents) {
    const id = sourceMessageId(d);
    if (id && known.has(id)) byMessage.set(id, [...(byMessage.get(id) ?? []), d]);
    else loose.push(d);
  }
  return { byMessage, loose };
}
