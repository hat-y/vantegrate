/**
 * Browser-side fetcher for the `/api/comparator/*` proxy.
 *
 * The browser never talks to the upstream directly — every call goes
 * through the catch-all route handler in
 * `src/app/api/comparator/[...path]/route.ts`. This file is a thin
 * `fetch` wrapper that:
 *
 *   1. Encodes the path into the catch-all segment.
 *   2. Stamps `Content-Type: application/json` on POST bodies.
 *   3. Surfaces non-2xx responses as thrown errors so callers can
 *      use try/catch instead of branching on `res.ok`.
 *
 * The component file (`ComparatorPage.tsx`) calls these helpers
 * from event handlers and effects.
 */

import type {
  AskAgentRequest,
  AskAgentResult,
  ComparatorModelRole,
  GetUsageRequest,
  GetUsageResult,
  JudgeFlowRequest,
  JudgeMultiRequest,
  JudgeMultiResult,
  ListRunsQuery,
  RunDetail,
  RunListItem,
  SaveHumanVoteRequest,
  SaveJudgeRequest,
  SaveRunRequest,
  StoreStatus,
} from '@/core/lib/comparator/backend';

class ComparatorApiError extends Error {
  status: number;
  /**
   * Raw response body when the upstream returned a non-JSON payload (e.g.
   * an HTML error page leaked through the proxy). Captured here so the
   * UI can surface it for debugging without losing the original signal.
   */
  rawBody?: string;
  constructor(status: number, message: string, opts?: { rawBody?: string }) {
    super(message);
    this.status = status;
    this.name = 'ComparatorApiError';
    if (opts?.rawBody !== undefined) this.rawBody = opts.rawBody;
  }
}

async function call<T>(method: 'GET' | 'POST' | 'PATCH', path: string[], body?: unknown, query?: Record<string, string | number | boolean>): Promise<T> {
  const url = new URL('/api/comparator/' + path.map(encodeURIComponent).join('/'), window.location.origin);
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
      // ignore
    }
    throw new ComparatorApiError(res.status, detail || res.statusText);
  }
  // Some endpoints may return empty bodies; default to {}.
  const text = await res.text();
  if (!text) return {} as T;
  // Defense in depth: the BFF proxy is supposed to replace non-JSON
  // upstream bodies with a JSON envelope, but if it ever leaks through
  // (e.g. a misconfigured CDN), don't let `JSON.parse` crash with a
  // bare `SyntaxError` that bubbles up unhandled into a React effect.
  // Surface it as a `ComparatorApiError` instead so callers can use a
  // single catch path.
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new ComparatorApiError(
      res.status,
      'Comparador: respuesta no-JSON del backend.',
      { rawBody: text.slice(0, 200) },
    );
  }
}

export const comparatorApi = {
  listCandidates: () => call<{ models: string[] }>('GET', ['models', 'candidates']),
  listJudges: () => call<{ models: string[] }>('GET', ['models', 'judges']),
  validateModels: (modelIds: string[]) =>
    call<{ accepted: string[]; rejected: Array<{ modelId: string; errorCode: string; errorMessage: string }> }>('POST', ['models', 'validate'], { modelIds }),
  setModelRole: (modelId: string, role: ComparatorModelRole) =>
    call<{ modelId: string; role: string }>('PATCH', ['models', modelId, 'role'], { role }),
  askAgent: (req: AskAgentRequest) =>
    call<AskAgentResult>('POST', ['agent'], req),
  getUsage: (req: GetUsageRequest) =>
    call<GetUsageResult>('POST', ['agent', 'usage'], req),
  judgeMulti: (req: JudgeMultiRequest) =>
    call<JudgeMultiResult>('POST', ['judge', 'multi'], req),
  judgeFlow: (req: JudgeFlowRequest) =>
    call<JudgeMultiResult>('POST', ['judge', 'flow'], req),
  saveRun: (req: SaveRunRequest) => call<StoreStatus>('POST', ['runs'], req),
  saveJudge: (runId: string, req: SaveJudgeRequest) =>
    call<StoreStatus>('POST', ['runs', runId, 'judge'], req),
  saveHumanVote: (runId: string, req: SaveHumanVoteRequest) =>
    call<StoreStatus>('POST', ['runs', runId, 'human'], req),
  listRuns: (query: ListRunsQuery = {}) => {
    const q: Record<string, string | number | boolean> = {};
    if (query.limit !== undefined) q.limit = query.limit;
    if (query.cursor) q.cursor = query.cursor;
    if (query.bankRunId) q.bankRunId = query.bankRunId;
    return call<{ runs: RunListItem[]; nextCursor: string | null }>('GET', ['runs'], undefined, q);
  },
  getRun: (runId: string) =>
    call<RunDetail | { error: string }>('GET', ['runs', runId]).catch((err) => {
      if (err instanceof ComparatorApiError && err.status === 404) return null;
      throw err;
    }),
};

export { ComparatorApiError };
export type {
  ComparatorModelRole,
  RunDetail,
  RunDetailJudge,
  RunDetailResult,
  RunListItem,
} from '@/core/lib/comparator/backend';
