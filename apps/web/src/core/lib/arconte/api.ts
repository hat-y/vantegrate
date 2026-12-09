/**
 * arconteApi — browser-side wrapper for `/api/arconte/[...path]`.
 *
 * The browser never talks to the backend directly — every call goes
 * through the catch-all route handler in
 * `src/app/api/arconte/[...path]/route.ts`. This file is a thin `fetch`
 * wrapper that:
 *
 *   1. Encodes the path into the catch-all segment.
 *   2. Stamps `Content-Type: application/json` on POST bodies.
 *   3. Surfaces non-2xx responses as thrown `ArconteApiError` so callers
 *      can use try/catch instead of branching on `res.ok`.
 *
 * The component file (`src/custom/pages/arconte/process/page.tsx`) and
 * the `useProcessDocument` hook call these helpers from event handlers
 * and effects. The 404/502/503 branch (backend not yet deployed) is
 * handled at the hook level — `useProcessDocument` catches the error and
 * sets `isBackendInitializing: true` so the UI can render
 * `<BackendInitializingNotice />` instead of a generic error toast.
 */

import type {
  ProcessRequest,
  RunDetail,
  RunListItem,
  RunResponse,
  RunsResponse,
} from './backend';
import { adaptRunDetail, adaptRunResponse } from './adapt';
import { ArconteApiError } from './backend';
import type { ArconteProcessResponse, ArconteRunDetail } from '@vantegrate/api-types';

const ARCONTE_PATH_PREFIX = '/api/arconte';

async function call<T>(
  method: 'GET' | 'POST' | 'PATCH',
  pathSegments: string[],
  body?: unknown,
  query?: Record<string, string | number | boolean>,
): Promise<T> {
  const url = new URL(
    ARCONTE_PATH_PREFIX + '/' + pathSegments.map(encodeURIComponent).join('/'),
    window.location.origin,
  );
  if (query) {
    for (const [k, v] of Object.entries(query)) {
      if (v !== undefined && v !== null) {
        url.searchParams.set(k, String(v));
      }
    }
  }
  const init: RequestInit = {
    method,
    headers: { 'Content-Type': 'application/json' },
    cache: 'no-store',
  };
  if (body !== undefined) {
    init.body = JSON.stringify(body);
  }
  const res = await fetch(url.toString(), init);
  if (!res.ok) {
    let detail = '';
    try {
      detail = await res.text();
    } catch {
      // ignore body-read failures; fall back to statusText below
    }
    throw new ArconteApiError(res.status, detail || res.statusText, {
      rawBody: detail ? detail.slice(0, 200) : undefined,
    });
  }
  // Some endpoints may return empty bodies; default to {}.
  const text = await res.text();
  if (!text) return {} as T;
  // Defense in depth: the BFF proxy is supposed to replace non-JSON
  // upstream bodies with a JSON envelope, but if it ever leaks through
  // (e.g. a misconfigured CDN), don't let `JSON.parse` crash with a
  // bare `SyntaxError` that bubbles up unhandled into a React effect.
  // Surface it as an `ArconteApiError` instead so callers can use a
  // single catch path.
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new ArconteApiError(
      res.status,
      'Arconte: respuesta no-JSON del backend.',
      { rawBody: text.slice(0, 200) },
    );
  }
}

export const arconteApi = {
  /**
   * Run the Arconte extraction against one or more models
   * (1..4). Returns the `RunResponse` with per-model results. Throws
   * `ArconteApiError` on non-2xx; callers (typically `useProcessDocument`)
   * catch and decide whether to show `<BackendInitializingNotice />`
   * (404/502/503) or a generic error toast.
   */
  process: async (req: ProcessRequest): Promise<RunResponse> =>
    adaptRunResponse(await call<ArconteProcessResponse>('POST', ['process'], req)),

  /**
   * List recent runs (most-recent-first). Mirrors the comparator
   * `listRuns` pattern: GET `/api/arconte/runs` with optional
   * `?limit=N` query param.
   */
  listRuns: (query?: { limit?: number }): Promise<RunsResponse> =>
    call<RunsResponse>('GET', ['runs'], undefined, query as Record<string, string | number | boolean> | undefined),

  /**
   * Fetch the full detail for a single past run, including the prompt,
   * schema hint, and per-model result rows. Returns `null` on 404
   * (matching the comparator pattern — the run was deleted or never
   * persisted). Other non-2xx statuses throw `ArconteApiError`.
   */
  getRun: async (runId: string): Promise<RunDetail | null> => {
    try {
      return adaptRunDetail(await call<ArconteRunDetail>('GET', ['runs', runId]));
    } catch (err) {
      if (err instanceof ArconteApiError && err.status === 404) return null;
      throw err;
    }
  },
};

export { ArconteApiError };
export type { ProcessRequest, RunDetail, RunListItem, RunResponse, RunsResponse } from './backend';
