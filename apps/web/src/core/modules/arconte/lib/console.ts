/**
 * Pure model of the Arconte Consola (T11, L11): the views of the bar, the Spanish copy of a
 * document status in the console, the document chip of a row and the order of a thread (messages
 * with the Arconte card of each document right after the message that carried it).
 */

import type {
  ArconteConversation,
  ArconteConsoleCounts,
  ArconteDocument,
  ChatMessageDto,
} from './contract';

export type ConsoleViewKey = 'all' | 'review' | 'error' | 'approved' | 'mine' | 'exported';

export const CONSOLE_VIEWS: { key: ConsoleViewKey; label: string }[] = [
  { key: 'all', label: 'Todas con documentos' },
  { key: 'review', label: 'Para revisar' },
  { key: 'error', label: 'Con error' },
  { key: 'approved', label: 'Listas para exportar' },
  { key: 'mine', label: 'Mías' },
  { key: 'exported', label: 'Exportadas' },
];

/** The count of a view in the bar (the API names them like the view keys). */
export function viewCount(key: ConsoleViewKey, counts: ArconteConsoleCounts): number {
  return counts[key];
}

/** Status of a document as the console says it ("En revisión", not the table's "Revisión"). */
export const CONSOLE_STATUS_LABEL: Record<string, string> = {
  processing: 'Procesando',
  review: 'En revisión',
  validated: 'Validado',
  approved: 'Aprobado',
  exported: 'Exportado',
  error: 'Con error',
};

export const CONSOLE_STATUS_TONE: Record<string, 'info' | 'warning' | 'primary' | 'success' | 'neutral' | 'danger'> = {
  processing: 'info',
  review: 'warning',
  validated: 'primary',
  approved: 'success',
  exported: 'neutral',
  error: 'danger',
};

export const CHANNEL_FILTERS = [
  { value: 'Whatsapp', label: 'WhatsApp' },
  { value: 'Web', label: 'Web' },
  { value: 'Instagram', label: 'Instagram' },
  { value: 'TikTok', label: 'TikTok' },
] as const;

export const STATUS_FILTERS = ['processing', 'review', 'validated', 'approved', 'exported', 'error'] as const;

export function statusLabel(status: string): string {
  return CONSOLE_STATUS_LABEL[status] ?? status;
}

/** `ARC-000147 · En revisión`: the chip of a row. */
export function chipText(latest: { code: string; status: string }): string {
  return `${latest.code} · ${statusLabel(latest.status)}`;
}

export interface ConsoleFilters {
  view: ConsoleViewKey;
  canal: string;
  estado: string;
  proveedor: string;
  search: string;
}

export const NO_FILTERS: ConsoleFilters = { view: 'all', canal: '', estado: '', proveedor: '', search: '' };

/** The query of the list: the default view and empty filters are left out. */
export function consoleQuery(f: ConsoleFilters): Record<string, string> {
  const q: Record<string, string> = {};
  if (f.view !== 'all') q.view = f.view;
  if (f.canal) q.canal = f.canal;
  if (f.estado) q.estado = f.estado;
  if (f.proveedor.trim()) q.proveedor = f.proveedor.trim();
  if (f.search.trim()) q.search = f.search.trim();
  return q;
}

/** How many filters besides the view are on (the badge of "Filtros"). */
export function activeFilterCount(f: ConsoleFilters): number {
  return [f.canal, f.estado, f.proveedor.trim()].filter(Boolean).length;
}

export function conversationTitle(c: ArconteConversation): string {
  return c.conversation.displayName?.trim() || c.conversation.phoneNumber;
}

/** The message a document came in: its `sourceReference` is `<conversation id>:<message id>`. */
export function sourceMessageId(doc: ArconteDocument): string | null {
  const ref = doc.sourceReference;
  if (!ref) return null;
  const id = ref.split(':')[1];
  return id || null;
}

export type ThreadEntry =
  | { kind: 'message'; message: ChatMessageDto }
  | { kind: 'card'; document: ArconteDocument };

/**
 * The thread in order: every message, and after the one that carried a document its Arconte card.
 * A card whose message is not in the page (older than it) closes the thread, oldest first.
 */
export function threadEntries(messages: ChatMessageDto[], documents: ArconteDocument[]): ThreadEntry[] {
  const byMessage = new Map<string, ArconteDocument[]>();
  const loose: ArconteDocument[] = [];
  const known = new Set(messages.map((m) => m.id));
  for (const d of documents) {
    const id = sourceMessageId(d);
    if (id && known.has(id)) byMessage.set(id, [...(byMessage.get(id) ?? []), d]);
    else loose.push(d);
  }
  const out: ThreadEntry[] = [];
  for (const m of messages) {
    out.push({ kind: 'message', message: m });
    for (const d of byMessage.get(m.id) ?? []) out.push({ kind: 'card', document: d });
  }
  for (const d of loose) out.push({ kind: 'card', document: d });
  return out;
}
