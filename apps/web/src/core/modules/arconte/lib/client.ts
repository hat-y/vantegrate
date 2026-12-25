/**
 * Browser-side client of `/api/arconte/*` (the BFF catch-all that forwards to the Rust API with
 * the session cookie). Non-2xx answers are thrown as `ArconteRequestError` carrying the Spanish
 * `message` and the `code` of the RFC 9457 problem the BFF adapts.
 */

import type {
  ArconteConversationDocuments,
  ArconteDocument,
  ArconteDocumentList,
  ArconteDocumentState,
  ArconteDocumentStates,
  ArconteInsights,
  ArcontePurchasePrices,
  ArconteSettings,
  ArconteUploadFile,
  ArconteUploadResponse,
} from './contract';
import { NETWORK_COPY, SafeError, errorText, parseProblem, safeFieldDetail } from '@/core/lib/errors/userError';

const BASE = '/api/arconte';

/** One rejected member of a body (`errors[]` of the RFC 9457 problem): JSON pointer + Spanish detail. */
export interface FieldProblem {
  pointer: string;
  detail: string;
}

export class ArconteRequestError extends SafeError {
  readonly status: number;
  readonly code: string | null;
  readonly fields: FieldProblem[];
  constructor(status: number, message: string, code: string | null = null, fields: FieldProblem[] = []) {
    super(message);
    this.name = 'ArconteRequestError';
    this.status = status;
    this.code = code;
    this.fields = fields;
  }
}

function fieldsOf(value: unknown): FieldProblem[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((e) => {
    const o = e as { pointer?: unknown; detail?: unknown };
    return typeof o?.pointer === 'string' && typeof o.detail === 'string'
      ? [{ pointer: o.pointer, detail: safeFieldDetail(o.detail) }]
      : [];
  });
}

const GENERIC = 'Ocurrió un error. Intentá de nuevo.';
/** Most ids `documents/states` answers in one request (`STATES_LIMIT` of the API). */
const STATES_LIMIT = 500;

function problemOf(status: number, text: string): ArconteRequestError {
  const body = parseProblem(text);
  const code = typeof body?.code === 'string' ? body.code : null;
  const detail = body?.message || body?.error;
  return new ArconteRequestError(
    status,
    errorText({ status, code, detail, fallback: body ? undefined : GENERIC }),
    code,
    fieldsOf(body?.errors),
  );
}

function url(path: string, query?: Record<string, string | number | boolean | undefined>): string {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(query ?? {})) {
    if (v !== undefined && v !== '') params.set(k, String(v));
  }
  const qs = params.toString();
  return `${BASE}/${path}${qs ? `?${qs}` : ''}`;
}

async function json<T>(
  method: string,
  path: string,
  body?: unknown,
  query?: Record<string, string | number | boolean | undefined>,
  signal?: AbortSignal,
): Promise<T> {
  const res = await fetch(url(path, query), {
    method,
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: 'no-store',
    signal,
  }).catch((err: unknown) => {
    if (signal?.aborted) throw err;
    throw new ArconteRequestError(0, NETWORK_COPY);
  });
  const text = await res.text();
  if (!res.ok) throw problemOf(res.status, text);
  return (text ? JSON.parse(text) : undefined) as T;
}

export interface ListQuery {
  days: number;
  status?: string;
  alertsOnly?: boolean;
  source?: string;
  q?: string;
  documentType?: string;
  supplier?: string;
  minTotal?: string;
  maxTotal?: string;
  dateFrom?: string;
  dateTo?: string;
  sort?: string;
  page?: number;
  pageSize?: number;
}

export const arconteDocuments = {
  list: (query: ListQuery, signal?: AbortSignal) =>
    json<ArconteDocumentList>(
      'GET',
      'documents',
      undefined,
      {
        // `0` («Todo») is `all` for the API.
        days: query.days || 'all',
        status: query.status,
        alertsOnly: query.alertsOnly ? 'true' : undefined,
        source: query.source,
        q: query.q,
        documentType: query.documentType,
        supplier: query.supplier,
        minTotal: query.minTotal,
        maxTotal: query.maxTotal,
        dateFrom: query.dateFrom,
        dateTo: query.dateTo,
        sort: query.sort,
        page: query.page,
        pageSize: query.pageSize,
      },
      signal,
    ),
  /** How the reading of these documents goes; a document that is gone has no entry. */
  states: async (ids: string[], signal?: AbortSignal): Promise<ArconteDocumentState[]> => {
    const out: ArconteDocumentState[] = [];
    for (let from = 0; from < ids.length; from += STATES_LIMIT) {
      const part = await json<ArconteDocumentStates>(
        'POST',
        'documents/states',
        { ids: ids.slice(from, from + STATES_LIMIT) },
        undefined,
        signal,
      );
      out.push(...part.documents);
    }
    return out;
  },
  get: (id: string, signal?: AbortSignal) =>
    json<ArconteDocument>('GET', `documents/${encodeURIComponent(id)}`, undefined, undefined, signal),
  patch: (id: string, body: Record<string, unknown>) =>
    json<ArconteDocument>('PATCH', `documents/${encodeURIComponent(id)}`, body),
  approve: (id: string) => json<ArconteDocument>('POST', `documents/${encodeURIComponent(id)}/approve`, {}),
  reprocess: (id: string) =>
    json<ArconteDocument>('POST', `documents/${encodeURIComponent(id)}/reprocess`, {}),
  voidDocument: (id: string, reason: string) =>
    json<ArconteDocument>('POST', `documents/${encodeURIComponent(id)}/void`, { reason }),
  remove: (id: string) => json<void>('DELETE', `documents/${encodeURIComponent(id)}`),
  settings: (signal?: AbortSignal) => json<ArconteSettings>('GET', 'settings', undefined, undefined, signal),
  saveSettings: (body: Record<string, unknown>) => json<ArconteSettings>('PUT', 'settings', body),
  insights: (days: number, signal?: AbortSignal) =>
    json<ArconteInsights>('GET', 'insights', undefined, { days }, signal),
  purchasePrices: (days: number, signal?: AbortSignal) =>
    json<ArcontePurchasePrices>('GET', 'purchase-prices', undefined, { days }, signal),
  /** URL of the stored original (served through the BFF, same origin, for the preview). */
  fileUrl: (id: string) => url(`documents/${encodeURIComponent(id)}/file`),
};

/**
 * The Consola is the chat console (`/api/chat/*`, `scope=arconte`); this only reads the cards of a
 * thread: the Arconte documents a conversation carries, oldest first.
 */
export const arconteConsole = {
  documents: (conversationId: string, signal?: AbortSignal) =>
    json<ArconteConversationDocuments>(
      'GET',
      `conversations/${encodeURIComponent(conversationId)}/documents`,
      undefined,
      undefined,
      signal,
    ),
};

export interface ExportedFile {
  blob: Blob;
  fileName: string;
  /** How many documents the file carries; `null` when the answer did not say. */
  count: number | null;
}

function fileNameOf(disposition: string | null, fallback: string): string {
  const m = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(disposition ?? '');
  return m ? decodeURIComponent(m[1]) : fallback;
}

/** Exports the chosen documents (every approved one when `ids` is empty) and returns the file. */
export async function exportDocuments(format: string, ids: string[]): Promise<ExportedFile> {
  const res = await fetch(url('documents/export'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(ids.length ? { format, ids } : { format }),
    cache: 'no-store',
  });
  if (!res.ok) throw problemOf(res.status, await res.text());
  const count = Number(res.headers.get('X-Arconte-Exported-Count') ?? '');
  return {
    count: count > 0 ? count : null,
    blob: await res.blob(),
    fileName: fileNameOf(res.headers.get('Content-Disposition'), `arconte-export.${format === 'xlsx' ? 'xlsx' : 'csv'}`),
  };
}

/** Largest file the intake takes (mirrors the API; a bigger one is refused here without sending). */
export const UPLOAD_MAX_BYTES = 4 * 1024 * 1024;

/**
 * Uploads ONE file (a request per file: the progress is per file and no request grows past the
 * limits of the proxy) and resolves with the API's verdict for it. Rejects only when the request
 * itself failed (network, session, server).
 */
export function uploadDocument(
  file: File,
  onProgress: (percent: number) => void,
): Promise<ArconteUploadFile> {
  return new Promise((resolve, reject) => {
    const form = new FormData();
    form.append('files', file, file.name);
    const xhr = new XMLHttpRequest();
    xhr.open('POST', url('documents/upload'));
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && e.total > 0) onProgress(Math.min(99, Math.round((e.loaded / e.total) * 100)));
    };
    xhr.onerror = () => reject(new ArconteRequestError(0, 'No se pudo contactar el servidor. Intentá de nuevo.'));
    xhr.onload = () => {
      if (xhr.status < 200 || xhr.status >= 300) {
        reject(problemOf(xhr.status, xhr.responseText));
        return;
      }
      try {
        const out = JSON.parse(xhr.responseText) as ArconteUploadResponse;
        const verdict = out.files?.[0];
        if (!verdict) throw new Error('empty');
        resolve(verdict);
      } catch {
        reject(new ArconteRequestError(xhr.status, GENERIC));
      }
    };
    xhr.send(form);
  });
}
