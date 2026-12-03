/**
 * arconteBackend — types and error class for the Arconte BFF.
 *
 * The browser never talks to bravik-back directly. All Arconte requests
 * go through `/api/arconte/[...path]/route.ts` which forwards to
 * `${BACK_URL}/api/arconte/...` with the JWT cookie as
 * `Authorization: Bearer`. This file mirrors the structural split used by
 * the comparator module (`@/core/lib/comparator/backend.ts` + the
 * `comparatorApi` wrapper in `src/custom/components/sellium/comparator/api.ts`):
 *
 *   - `backend.ts`  — types + error class (this file).
 *   - `api.ts`      — the `call<T>` helper + named `arconteApi` exports.
 *   - `__tests__/api.test.ts` — vitest coverage for the helper.
 *
 * The shape of `ProcessRequest`, `ProcessResult`, and `ProcessError`
 * mirrors the upstream Bravik `arconte` module response (sibling change
 * `arconte-backend-mvp`). See `openspec/changes/arconte-mvp/spec.md`
 * §4.4 for the contract.
 */

/**
 * Request body sent from the Procesar tab to the BFF.
 * Mirrors the Zod schema `ArconteProcessBodySchema` on the backend.
 */
export interface ProcessRequest {
  /** Base64-encoded file content (PDF / JPG / PNG / WEBP). */
  base64: string;
  /** MIME type of the uploaded file. */
  mime: string;
  /**
   * 1..4 OpenRouter model IDs to fan out in parallel.
   * The first entry drives the "primary" result; the rest are "compare" results.
   */
  models: string[];
  /** Optional full prompt override. If absent, the default "Factura AR" extractor is used. */
  prompt?: string;
  /** Optional JSON-schema hint describing the expected `documento` shape. */
  schemaHint?: string;
}

/**
 * One per-model result inside a `RunResponse.results[]` array.
 *
 * Discriminated union: `ok: true` for a successful extraction,
 * `ok: false` for a per-model failure (e.g. OpenRouter 429, network timeout).
 * Per-model failures are isolated — they do NOT fail the entire run.
 */
export type ProcessResultItem =
  | {
      ok: true;
      modelo: string;
      /** Parsed JSON document from the LLM, matching the user's schema. */
      documento: Record<string, unknown>;
      procesamiento: {
        modelo: string;
        tipo_archivo: string;
        tokens_entrada: number;
        tokens_salida: number;
        costo_usd: number;
        costo_por_1000_docs_usd: number;
        latencia_ms: number;
      };
    }
  | {
      ok: false;
      modelo: string;
      error: {
        code: string;
        message: string;
      };
      is_error: true;
    };

/**
 * Response envelope from `POST /api/arconte/process`.
 * One run produces 1..N result items (one per requested model).
 */
export interface RunResponse {
  ok: true;
  /** Server-generated run id (uuid). Maps to `arconte_runs.run_id` in Postgres. */
  run_id: string;
  results: ProcessResultItem[];
}

/**
 * Summary row returned by `GET /api/arconte/runs` (the history list).
 * Each row represents one past run; the detail (prompt, individual
 * per-model results) is loaded lazily via `GET /api/arconte/runs/:runId`.
 */
export interface RunListItem {
  /** Database primary key (integer). */
  id: string;
  /** Server-generated run UUID. */
  runId: string;
  /** ISO-8601 timestamp of when the run was created. */
  runTs: string;
  /** OpenRouter model IDs used in this run (1..4). */
  models: string[];
  /** Auth subject that created the run. */
  createdBy: string;
}

/**
 * A single per-model result row inside a `RunDetail` payload.
 * Mirrors the backend's `arconte_run_results` table.
 */
export interface RunResultRow {
  /**
   * Database primary key for this per-model result row.
   * NOTE: backend uses `resultId` (not `id`) to disambiguate from the
   * parent run's id. Using `id` here was a typo — fixed in fix(arconte):
   * align-frontend-type-with-backend.
   */
  resultId: string;
  /** OpenRouter model ID (e.g. `google/gemini-3.1-flash-lite`). */
  model: string;
  /**
   * Parsed JSON document extracted by the LLM.
   * Backend returns this as the parsed object (drizzle reads jsonb column);
   * null when the model returned no JSON.
   */
  response: Record<string, unknown> | null;
  /** End-to-end latency in milliseconds. */
  latencyMs: number;
  /** Prompt tokens consumed (null when the provider didn't report it). */
  promptTokens: number | null;
  /** Completion tokens consumed. */
  completionTokens: number | null;
  /**
   * Estimated USD cost for this model call.
   * NOTE: backend serializes this as a STRING (Postgres `numeric(12,8)`
   * returned as text to preserve precision). Components that display
   * it should accept string | number defensively.
   */
  costUsd: number | string | null;
  /** True when this model returned an error (e.g. OpenRouter 429). */
  isError: boolean;
}

/**
 * Full detail for a single past run, returned by
 * `GET /api/arconte/runs/:runId`. Includes the original prompt,
 * the schema hint, and every per-model result row.
 */
export interface RunDetail extends RunListItem {
  /** The full prompt text sent to the LLM (null if the default was used). */
  prompt: string | null;
  /** Optional JSON-schema hint describing the expected `documento` shape. */
  schemaHint: string | null;
  /** Per-model extraction results (1..4 rows). */
  results: RunResultRow[];
}

/**
 * ArconteApiError — thrown by the `call<T>` helper on non-2xx upstream
 * responses. Mirrors `ComparatorApiError` so callers can use a single
 * try/catch path and recover specific status codes (e.g. 404/502/503
 * mean "backend not deployed" — show the graceful UX).
 */
export class ArconteApiError extends Error {
  status: number;
  /**
   * Raw response body when the upstream returned a non-JSON payload
   * (e.g. an HTML error page leaked through the proxy). Captured here
   * so the UI can surface it for debugging without losing the original
   * signal.
   */
  rawBody?: string;
  constructor(status: number, message: string, opts?: { rawBody?: string }) {
    super(message);
    this.status = status;
    this.name = 'ArconteApiError';
    if (opts?.rawBody !== undefined) this.rawBody = opts.rawBody;
  }
}
