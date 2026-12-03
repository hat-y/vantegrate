/**
 * comparatorBackend — server-only upstream client for the Bravik comparator.
 *
 * Auth: Bravik's `/api/comparator/*` routes are JWT-authenticated
 * (`@fastify/jwt` with the shared `JWT_SECRET`). The cookie
 * `vantegrate_session` is set server-side by the Stage 7B-1 BFF; we forward
 * it as `Authorization: Bearer`.
 *
 * This helper mirrors `chatClient.ts`:
 *   - runs in the server (RSC or Route Handlers),
 *   - reads the cookie from the request context,
 *   - forwards it as the `Authorization: Bearer` header,
 *   - uses the same 60 s timeout,
 *   - passes through 4xx/5xx with the upstream body verbatim.
 *
 * The browser never imports this file. All comparator calls from the UI go
 * through `/api/comparator/*` (the catch-all proxy in
 * `src/app/api/comparator/[...path]/route.ts`) which forwards the request
 * here. This keeps secrets and cookies server-side.
 *
 * Public surface (consumed by the route handler and by RSC prefetch via
 * `comparatorClient.ts`):
 *   - `upstream.listCandidates()`            → GET  /api/comparator/models/candidates
 *   - `upstream.listJudges()`                → GET  /api/comparator/models/judges
 *   - `upstream.validateModels(modelIds)`    → POST /api/comparator/models/validate
 *   - `upstream.setModelRole(modelId, role)` → PATCH /api/comparator/models/:modelId/role
 *   - `upstream.askAgent(req)`               → POST /api/comparator/agent
 *   - `upstream.getUsage(req)`               → POST /api/comparator/agent/usage
 *   - `upstream.judgeMulti(req)`             → POST /api/comparator/judge/multi
 *   - `upstream.judgeFlow(req)`              → POST /api/comparator/judge/flow
 *   - `upstream.saveRun(req)`                → POST /api/comparator/runs
 *   - `upstream.saveJudge(runId, req)`      → POST /api/comparator/runs/:id/judge
 *   - `upstream.saveHumanVote(runId, req)`  → POST /api/comparator/runs/:id/human
 *   - `upstream.listRuns(query)`             → GET  /api/comparator/runs
 *   - `upstream.getRun(runId)`               → GET  /api/comparator/runs/:id
 *
 * Response shapes come from `~/projects/vantegrate-backend/` (Drizzle
 * schema + comparatorRepo.ts). Field names mirror the JSON the upstream
 * emits — no renaming.
 */

import 'server-only';
import { resolveBackBaseUrl } from '@/core/lib/backBaseUrl';
import { cookies } from 'next/headers';

// Upstream `judge/flow` (gemini-2.5-pro) commonly lands between 8 and 12 s
// and can spike further with long transcripts, so we give the helper a
// comfortable margin over the backend's chatCompletions ceiling (120 s).
// Mirrors the timeout in `src/app/api/comparator/[...path]/route.ts`.
const TIMEOUT_MS = 60_000;

function getBackendUrl(): string {
  // Stage 7B-3: prefer the canonical BRAVIK_BACK_URL (single source of
  // truth, set by the deploy manifests). CHAT_BACKEND_URL remains a
  // legacy alias only for environments that haven't migrated their
  // compose env vars yet. `resolveBackBaseUrl` returns a host-only URL
  // (any trailing `/api` is stripped defensively) so this file's own
  // `/api/comparator/...` prefix produces a single-`/api` path.
  return resolveBackBaseUrl();
}

async function getUserCookieHeader(): Promise<string> {
  const cookieStore = await cookies();
  const token = cookieStore.get('vantegrate_session')?.value;
  if (!token) {
    throw new Error('comparatorBackend: no hay session de usuario (vantegrate_session)');
  }
  return `vantegrate_session=${token}`;
}

// ============================================================================
// Types — mirror upstream JSON verbatim.
// ============================================================================

/**
 * Stage 7B-3: Bravik /api/comparator/models/validate returns
 * `{ accepted: string[], rejected: RejectedModel[] }` where each
 * rejection has `errorCode`/`errorMessage`. We map the rejection
 * entries to a normalized shape that the UI already knows how to render
 * (`model` + `detail` flag via `ok`), so consumers keep a single shape.
 */
export interface ValidateModelResult {
  model: string;
  ok: boolean;
  detail: string;
  errorCode?: string;
}

/** @deprecated legacy shape; Bravik no longer emits `statuses`. */
export type ValidateModelStatus = ValidateModelResult;


export interface AskAgentResult {
  response: string;
  latencyMs: number;
  model: string;
  toolsCalled: string[];
  toolCallCount: number;
  promptTokens: number | null;
  completionTokens: number | null;
  costUsd: number | null;
  executionId: string | null;
}

/**
 * Stage 7B-4: Bravik agent wire shape — flat, no legacy translation.
 * sessionId is the conversation key (derived from convKey in the UI).
 */
export interface AskAgentRequest {
  sessionId: string;
  chatInput: string;
  model: string;
  displayName?: string;
}
/**
 * Stage 7B-4: Bravik usage wire shape — model only.
 */
export interface GetUsageResult {
  found: boolean;
  estimatedPromptTokens: number | null;
  estimatedCompletionTokens: number | null;
  estimatedCostUsd: number | null;
}

export interface GetUsageRequest {
  model: string;
}

export interface JudgeMultiResult {
  scores: Array<number | null>;
  winnerIndex: number | null;
  reason: string;
  judgeModel: string;
}

export interface JudgeMultiRequest {
  question: string;
  models: string[];
  responses: string[];
  judgeModel?: string;
}

export interface JudgeFlowRequest {
  models: string[];
  transcripts: string[];
  judgeModel?: string;
}

export interface EvalRunResultPayload {
  resultId: string;
  model: string;
  response: string | null;
  latencyMs: number | null;
  promptTokens: number | null;
  completionTokens: number | null;
  costUsd: number | null;
  toolCallCount?: number;
  toolsCalled?: string[] | null;
  executionId?: string | null;
  isError?: boolean;
}

export interface SaveRunRequest {
  runId: string;
  runTs: string;
  mode: 'manual' | 'bank';
  question: string;
  convKey?: string | null;
  bankRunId?: string | null;
  qIndex?: number;
  judgeModels?: string | null;
  createdBy?: string | null;
  results: EvalRunResultPayload[];
}

export interface SaveJudgeScore {
  i: number;
  score: number | null;
}

export interface SaveJudgeEntry {
  judgeId: string;
  judgeModel: string;
  winnerModel: string | null;
  reason: string | null;
  scores: SaveJudgeScore[];
}

export interface SaveJudgeRequest {
  judges: SaveJudgeEntry[];
}

export interface SaveHumanVoteRequest {
  model: string;
}

/**
 * Stage 7B-3 compatibility: the user-owned UI still inspects
 * `StoreStatus` with the legacy `'OK' | 'SKIP'` discriminator and reads
 * `detail?`. We keep the legacy shape; a DuplicateRunError from the
 * transport layer is translated into `{ status: 'SKIP', runId, detail
 * }` at the upstream boundary so the existing UI keeps rendering. A
 * future Stage 7B-4 slice should switch consumers to a typed `result`
 * discriminator instead of a string sentinel.
 */
export interface StoreStatus {
  status: 'OK' | 'SKIP';
  runId: string;
  detail?: string;
}

export interface RunListItem {
  runId: string;
  runTs: string;
  mode: 'manual' | 'bank';
  question: string;
  convKey: string | null;
  bankRunId: string | null;
  qIndex: number;
  judgeModels: string | null;
  createdBy: string | null;
  createdAt: string;
  resultCount: number;
  models: string[];
}

export interface RunDetailResult {
  resultId: string;
  model: string;
  response: string | null;
  latencyMs: number | null;
  promptTokens: number | null;
  completionTokens: number | null;
  costUsd: number | null;
  toolCallCount: number;
  toolsCalled: string[] | null;
  executionId: string | null;
  isError: boolean;
  createdAt: string;
}

export interface RunDetailJudge {
  judgeId: string;
  judgeModel: string;
  winnerModel: string | null;
  reason: string | null;
  scores: unknown;
  createdAt: string;
}

export interface RunDetail {
  run: {
    runId: string;
    runTs: string;
    mode: 'manual' | 'bank';
    question: string;
    convKey: string | null;
    bankRunId: string | null;
    qIndex: number;
    judgeModels: string | null;
    createdBy: string | null;
    createdAt: string;
  };
  results: RunDetailResult[];
  judges: RunDetailJudge[];
  humanWinner: { model: string; createdAt: string; updatedAt: string } | null;
}

/**
 * Stage 7B-4: Bravik cursor-only pagination. beforeTs removed.
 */
export interface ListRunsQuery {
  limit?: number;
  cursor?: string;
  bankRunId?: string;
}

/**
 * Role a catalog model can carry in `comparator_models.role`. The four-value
 * Zod-validated union (`'', 'candidate', 'judge', 'both'`) is mirrored verbatim
 * from the backend `RoleBody` schema in `comparatorModels.ts`. The UI uses:
 *   - `''`         → neither a candidate nor a judge (clear role).
 *   - `candidate`  → only in the candidates catalog.
 *   - `judge`      → only in the judges catalog.
 *   - `both`       → appears in both catalogs.
 *
 * `listCandidates()` returns roles { `candidate`, `both`, `''` };
 * `listJudges()`    returns roles { `judge`, `both` }. See
 * `comparatorModelService.ts` in the back.
 */
export type ComparatorModelRole = '' | 'candidate' | 'judge' | 'both';

// ============================================================================
// HTTP plumbing
// ============================================================================

/**
 * Generic upstream fetch helper. Mirrors `chatClient.request` shape.
 *
 * Pass-through behavior on non-2xx: throws `Error` whose message starts
 * with `comparator backend devolvió <status>: <body>` so callers (or the
 * catch-all route handler) can extract the original status code.
 */
async function request<T>(
  method: 'GET' | 'POST' | 'PATCH',
  path: string,
  body?: unknown,
  query?: Record<string, string | number | boolean>
): Promise<T> {
  const baseUrl = getBackendUrl();
  const cookieHeader = await getUserCookieHeader();

  const searchParams = new URLSearchParams();
  if (query) {
    for (const [k, v] of Object.entries(query)) {
      if (v !== undefined && v !== null) {
        searchParams.set(k, String(v));
      }
    }
  }
  const qs = searchParams.toString();
  // Stage 7B-3: Bravik registers every comparator route under /api.
  const url = `${baseUrl}/api/comparator${path}${qs ? `?${qs}` : ''}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);

  try {
    const headers: Record<string, string> = {
      Cookie: cookieHeader,
    };
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }

    const res = await fetch(url, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: controller.signal,
      cache: 'no-store',
    });

    if (!res.ok) {
      const text = await res.text();
      // Stage 7B-3: surface Bravik's distinct failure modes via typed
      // Error subclasses so callers (e.g. saveRun, validateModels) can
      // branch explicitly. Anything else keeps the legacy passthrough.
      if (res.status === 409) {
        throw new DuplicateRunError(text);
      }
      if (res.status === 503) {
        throw new ComparatorDisabledError(text);
      }
      if (res.status === 403) {
        throw new ComparatorForbiddenError(text);
      }
      throw new Error(`comparator backend devolvió ${res.status}: ${text}`);
    }
    return (await res.json()) as T;
  } finally {
    clearTimeout(timer);
  }
}

// ============================================================================
  /**
   * Stage 7B-3 typed errors so callers can branch on the upstream's
   * failure mode (`409` duplicate, `403` admin-only, `503` disabled).
   * Anything else propagates as a plain `Error` with the
   * `comparator backend devolvió <status>:` prefix.
   */
  export class DuplicateRunError extends Error {
    constructor(public readonly body: string) {
      super(`comparator backend devolvió 409: ${body}`);
      this.name = 'DuplicateRunError';
    }
  }
  export class ComparatorForbiddenError extends Error {
    constructor(public readonly body: string) {
      super(`comparator backend devolvió 403: ${body}`);
      this.name = 'ComparatorForbiddenError';
    }
  }
  export class ComparatorDisabledError extends Error {
    constructor(public readonly body: string) {
      super(`comparator backend devolvió 503: ${body}`);
      this.name = 'ComparatorDisabledError';
    }
  }

// Public API surface
// ============================================================================

export const upstream = {
  listCandidates(): Promise<{ models: string[] }> {
    return request<{ models: string[] }>('GET', '/models/candidates');
  },

  listJudges(): Promise<{ models: string[] }> {
    return request<{ models: string[] }>('GET', '/models/judges');
  },

  async validateModels(modelIds: string[]): Promise<{
    statuses: ValidateModelStatus[];
  }> {
    // Stage 7B-3 translation: Bravik returns
    // `{ accepted: string[], rejected: [{ modelId, errorCode,
    // errorMessage }] }`. We fold both back into the legacy
    // `statuses: ValidateModelStatus[]` shape the user-owned UI
    // consumes. A Stage 7B-4 slice should switch consumers to the
    // strict shape via `validateModelsStrict` below.
    type Strict = {
      accepted: string[];
      rejected: Array<{ modelId: string; errorCode: string; errorMessage: string }>;
    };
    const strict = await request<Strict>('POST', '/models/validate', {
      modelIds,
    });
    const statuses: ValidateModelStatus[] = [];
    for (const modelId of strict.accepted) {
      statuses.push({ model: modelId, ok: true, detail: '' });
    }
    for (const r of strict.rejected) {
      statuses.push({ model: r.modelId, ok: false, detail: r.errorMessage });
    }
    return { statuses };
  },

  /**
   * Strict Bravik-shape validate. Stage 7B-4 will switch consumers
   * over to this once the user-owned UI migrates off the legacy
   * `statuses: ValidateModelStatus[]` shape.
   */
  validateModelsStrict(modelIds: string[]): Promise<{
    accepted: string[];
    rejected: Array<{ modelId: string; errorCode: string; errorMessage: string }>;
  }> {
    return request('POST', '/models/validate', { modelIds });
  },

  /**
   * Cambia el `role` de un modelo del catálogo (admin path). El backend lo
   * traduce a UPDATE en `comparator_models.role` sin tocar precios ni
   * `is_active`, y devuelve 404 si el modelId no existe (no upsert). El
   * frontend lo usa desde el comparador para promover/quitar jueces
   * directamente desde la UI.
   *
   * Side effect en DB: una fila de `comparator_models` (UPDATE de `role`).
   * Tras un 200 el frontend debe volver a fetchear `listCandidates()` y
   * `listJudges()` para reflejar los cambios en los dropdowns.
   *
   *   PATCH /comparator/models/:modelId/role
   *     body: { role: '' | 'candidate' | 'judge' | 'both' }
   *     200:  { modelId: string; role: string }
   *     404:  { error: 'model_not_found' }
   *     400:  { error: 'body inválido', detail: string }
   *     500:  { error: 'internal_error', detail: string }
   *
   * Passthrough on non-2xx (vía `request()`) throws `Error` whose message
   * starts with `comparator backend devolvió <status>: <body>` para que el
   * caller pueda distinguir 404 (modelo no catalogado) de un 500 (failure).
   */
  setModelRole(
    modelId: string,
    role: ComparatorModelRole,
  ): Promise<{ modelId: string; role: string }> {
    return request<{ modelId: string; role: string }>(
      'PATCH',
      `/models/${encodeURIComponent(modelId)}/role`,
      { role },
    );
  },

  askAgent(req: AskAgentRequest): Promise<AskAgentResult> {
    // Stage 7B-4: pass-through — UI now sends canonical Bravik shape.
    return request<AskAgentResult>('POST', '/agent', req);
  },

  getUsage(req: GetUsageRequest): Promise<GetUsageResult> {
    // Stage 7B-4: pass-through to Bravik's /agent/usage.
    return request<GetUsageResult>('POST', '/agent/usage', req);
  },

  judgeMulti(req: JudgeMultiRequest): Promise<JudgeMultiResult> {
    return request<JudgeMultiResult>('POST', '/judge/multi', req);
  },

  judgeFlow(req: JudgeFlowRequest): Promise<JudgeMultiResult> {
    return request<JudgeMultiResult>('POST', '/judge/flow', req);
  },

  async saveRun(req: SaveRunRequest): Promise<StoreStatus> {
    try {
      return await request<StoreStatus>('POST', '/runs', req);
    } catch (e) {
      // Bravik returns 409 for duplicate runId; the legacy UI
      // expects a `SKIP` sentinel. Translate at the boundary.
      if (e instanceof DuplicateRunError) {
        return { status: 'SKIP', runId: req.runId, detail: e.body };
      }
      throw e;
    }
  },

  async saveJudge(runId: string, req: SaveJudgeRequest): Promise<StoreStatus> {
    try {
      return await request<StoreStatus>(
        'POST',
        `/runs/${encodeURIComponent(runId)}/judge`,
        req,
      );
    } catch (e) {
      if (e instanceof DuplicateRunError) {
        return { status: 'SKIP', runId, detail: e.body };
      }
      throw e;
    }
  },

  async saveHumanVote(
    runId: string,
    req: SaveHumanVoteRequest,
  ): Promise<StoreStatus> {
    try {
      return await request<StoreStatus>(
        'POST',
        `/runs/${encodeURIComponent(runId)}/human`,
        req,
      );
    } catch (e) {
      if (e instanceof DuplicateRunError) {
        return { status: 'SKIP', runId, detail: e.body };
      }
      throw e;
    }
  },

  listRuns(
    query: ListRunsQuery = {},
  ): Promise<{ runs: RunListItem[]; nextCursor: string | null }> {
    // Stage 7B-4: Bravik cursor pagination.
    const q: Record<string, string | number | boolean> = {};
    if (query.limit !== undefined) q.limit = query.limit;
    if (query.cursor) q.cursor = query.cursor;
    if (query.bankRunId) q.bankRunId = query.bankRunId;
    return request<{ runs: RunListItem[]; nextCursor: string | null }>(
      'GET',
      '/runs',
      undefined,
      q,
    );
  },

  getRun(runId: string): Promise<RunDetail | null> {
    // 404 from the upstream is a normal case (run doesn't exist). The
    // upstream returns `{ error: "run no encontrado" }` with status 404;
    // `request` would throw. We translate that specific case to null so
    // the UI can render an empty-state instead of an error toast.
    return request<RunDetail>('GET', `/runs/${encodeURIComponent(runId)}`).catch(
      (err: unknown) => {
        if (err instanceof Error && err.message.includes('comparator backend devolvió 404')) {
          return null;
        }
        throw err;
      }
    );
  },
};