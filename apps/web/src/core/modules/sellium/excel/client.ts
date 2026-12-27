/** The steps of bringing a file in, through `/api/sellium/imports`. */

import type {
  ImportConfirmRequest,
  ImportDto,
  ImportListDto,
  ImportReviewDto,
  ImportRowRequest,
  ImportSetupRequest,
} from '@vantegrate/api-types';
import { errorText, isBusy, parseProblem, SafeError } from '@/core/lib/errors/userError';

export class ImportError extends SafeError {
  constructor(
    readonly status: number,
    readonly code: string | null,
    message: string,
    /** The row the API names, when a save failed on one. */
    readonly row: number | null = null,
  ) {
    super(message);
  }

  /** The request may have been done and only its answer lost: ask before saying. */
  get lost(): boolean {
    // Both are clear refusals: nothing was done.
    if (this.code === 'BUSY' || (this.code === 'IMPORT_NOT_SAVED' && this.status >= 500)) return false;
    return this.status === 0 || this.status === 408 || this.status >= 500;
  }
}

/** Somebody's request is writing this load right now: wait and ask, it is no failure. */
export const isInProgress = (error: unknown) =>
  (error as { code?: unknown } | null)?.code === 'IMPORT_IN_PROGRESS';

/** Refused only because something else was being saved: the same request can be sent again. */
export const isTryAgain = (error: unknown) =>
  isBusy(error) || (error as { code?: unknown } | null)?.code === 'IMPORT_BUSY';

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  let response: Response;
  let text: string;
  try {
    response = await fetch(`/api/sellium/imports${path}`, { ...init, cache: 'no-store' });
    text = await response.text();
  } catch {
    throw new ImportError(0, null, errorText({ status: 0 }));
  }
  const body = parseProblem(text);
  if (!response.ok) {
    const code = typeof body?.code === 'string' ? body.code : null;
    const errors = Array.isArray(body?.errors) ? (body.errors as Array<{ pointer?: string }>) : [];
    const row = /^\/rows\/(\d+)$/.exec(errors[0]?.pointer ?? '')?.[1];
    // The BFF already wrote `message` for a person.
    const message =
      typeof body?.message === 'string' ? body.message : errorText({ status: response.status, code });
    throw new ImportError(response.status, code, message, row ? Number(row) : null);
  }
  // A success nobody can read is as good as lost.
  if (!body) throw new ImportError(502, null, errorText({ status: 502 }));
  return body as T;
}

const send = <T>(method: string, path: string, body: unknown) =>
  call<T>(path, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

const at = (id: string) => `/${encodeURIComponent(id)}`;

export const imports = {
  upload(object: string, file: File) {
    const form = new FormData();
    form.append('object', object);
    form.append('file', file);
    return call<ImportDto>('', { method: 'POST', body: form });
  },
  list: (object: string) => call<ImportListDto>(`?object=${object}`),
  get: (id: string) => call<ImportDto>(at(id)),
  setUp: (id: string, change: ImportSetupRequest) => send<ImportDto>('PATCH', at(id), change),
  review: (id: string, filter: string, page: number) =>
    call<ImportReviewDto>(`${at(id)}/review?filter=${filter}&page=${page}`),
  correct: (id: string, row: number, change: ImportRowRequest) =>
    send<ImportReviewDto>('PATCH', `${at(id)}/rows/${row}`, change),
  confirm: (id: string, request: ImportConfirmRequest) =>
    send<ImportDto>('POST', `${at(id)}/confirm`, request),
  undo: (id: string) => send<ImportDto>('POST', `${at(id)}/undo`, {}),
  problemsUrl: (id: string, format: 'xlsx' | 'csv') => `/api/sellium/imports${at(id)}/problems?format=${format}`,

  /**
   * Whether a save or an undo whose answer was lost was done. An empty change takes the load's
   * turn, or says it is still being written (`running`).
   */
  async outcome(id: string): Promise<'draft' | 'saved' | 'undone' | 'running' | 'gone' | 'unknown'> {
    try {
      await send('PATCH', at(id), {});
      return 'draft';
    } catch (error) {
      const code = error instanceof ImportError ? error.code : null;
      if (code === 'IMPORT_ALREADY_SAVED') return 'saved';
      if (code === 'IMPORT_UNDONE') return 'undone';
      if (code === 'IMPORT_IN_PROGRESS') return 'running';
      if (code === 'IMPORT_NOT_FOUND') return 'gone';
      return 'unknown';
    }
  },
};
