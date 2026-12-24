'use client';

/**
 * The person's saved view: written only when they ask, and marked as theirs. A person has one per
 * list; it is created as the default the first time and updated after that, sending only what
 * differs, so a column or a condition they cannot see today stays stored. A row the screen of
 * before wrote by itself becomes theirs, whole.
 *
 * 412 re-reads the view and retries once; at the limit of 100 views (which the automatic saving
 * of before could fill) the last one changed becomes the saved view.
 */

import { useCallback, useState } from 'react';
import { BackendError, NETWORK_COPY, parseProblem, userMessage } from '@/core/lib/errors/userError';
import type { ViewDifferences, viewContent } from '@/core/lib/listView';
import { viewEtag, type ViewPreferenceDTO, type ViewSaveStatus } from '@/core/types/viewPreferences';

export const VIEW_CONFLICT_MESSAGE =
  'Otra persona cambió esta vista. Recargá la página para ver los cambios e intentá de nuevo.';
const SAVE_FAILED = 'No se pudo guardar la vista. Intentá de nuevo.';
const REMOVE_FAILED = 'No se pudo quitar la vista. Intentá de nuevo.';

type Content = ReturnType<typeof viewContent>;

export interface UseViewPreferencesResult {
  status: ViewSaveStatus;
  errorMessage: string | null;
  /** True when it was saved. */
  save: (content: Content, differences: ViewDifferences) => Promise<boolean>;
  /** True when it was taken away. */
  remove: () => Promise<boolean>;
}

/** `row`: the person's default view of the list, saved by them or not. */
export function useViewPreferences(apiName: string, row: ViewPreferenceDTO | null): UseViewPreferencesResult {
  const [status, setStatus] = useState<ViewSaveStatus>('idle');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  // Another view (or a newer version) came with the page: the last outcome is not about it.
  const current = `${apiName}|${row?.id}|${row?.version}`;
  const [of, setOf] = useState(current);
  if (of !== current) {
    setOf(current);
    if (status !== 'saved') setStatus('idle');
    setErrorMessage(null);
  }

  const save = useCallback(
    async (content: Content, differences: ViewDifferences) => {
      setStatus('saving');
      setErrorMessage(null);
      try {
        await write(apiName, row, content, differences);
        setStatus('saved');
        return true;
      } catch (err) {
        setErrorMessage(
          err instanceof BackendError && err.status === 412
            ? VIEW_CONFLICT_MESSAGE
            : userMessage(err, err instanceof BackendError ? SAVE_FAILED : NETWORK_COPY),
        );
        setStatus('error');
        return false;
      }
    },
    [apiName, row],
  );

  const remove = useCallback(async () => {
    if (!row) return false;
    setErrorMessage(null);
    try {
      const res = await fetch(`${viewsPath(apiName)}/${encodeURIComponent(row.id)}`, {
        method: 'DELETE',
        credentials: 'same-origin',
      });
      // Already gone is what was asked for.
      if (!res.ok && res.status !== 404) {
        throw new BackendError(res.status, parseProblem(await res.text()), REMOVE_FAILED);
      }
      setStatus('idle');
      return true;
    } catch (err) {
      setErrorMessage(userMessage(err, NETWORK_COPY));
      return false;
    }
  }, [apiName, row]);

  return { status, errorMessage, save, remove };
}

const viewsPath = (apiName: string) => `/api/objects/${encodeURIComponent(apiName)}/views`;

async function write(apiName: string, row: ViewPreferenceDTO | null, content: Content, differences: ViewDifferences) {
  const views = viewsPath(apiName);
  const whole = { ...content, saved_by_person: true };
  if (!row) {
    const first = { ...whole, is_default: true };
    try {
      await send('POST', views, first);
    } catch (err) {
      if (!(err instanceof BackendError) || err.code !== 'VIEW_LIMIT_REACHED') throw err;
      const [last] = await list(views);
      if (!last) throw err;
      await send('PATCH', `${views}/${encodeURIComponent(last.id)}`, first, last.version);
    }
    return;
  }
  const body = row.savedByPerson
    ? {
        ...(differences.columns ? { columns: content.columns } : {}),
        ...(differences.filters ? { filters: content.filters } : {}),
        ...(differences.sort ? { sort: content.sort } : {}),
        ...(differences.pageSize ? { page_size: content.page_size } : {}),
        saved_by_person: true,
      }
    : whole;
  const path = `${views}/${encodeURIComponent(row.id)}`;
  try {
    await send('PATCH', path, body, row.version);
  } catch (err) {
    if (!(err instanceof BackendError) || err.status !== 412) throw err;
    const fresh = (await list(views)).find((v) => v.id === row.id);
    if (!fresh) throw err;
    await send('PATCH', path, body, fresh.version);
  }
}

async function send(method: 'POST' | 'PATCH', path: string, body: object, version?: number): Promise<void> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  // With a version, a write made meanwhile answers 412.
  if (version !== undefined) headers['If-Match'] = viewEtag(version);
  const res = await fetch(path, { method, headers, credentials: 'same-origin', body: JSON.stringify(body) });
  if (!res.ok) throw new BackendError(res.status, parseProblem(await res.text()));
}

async function list(path: string): Promise<ViewPreferenceDTO[]> {
  const res = await fetch(path, { method: 'GET', credentials: 'same-origin' });
  if (!res.ok) throw new BackendError(res.status, parseProblem(await res.text()));
  const raw = (await res.json()) as { items?: ViewPreferenceDTO[] };
  return raw.items ?? [];
}
