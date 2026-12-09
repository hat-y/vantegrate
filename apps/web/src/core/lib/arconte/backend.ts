/**
 * arconteBackend — contract types and error class for the Arconte BFF.
 *
 * The browser never talks to the backend directly. All Arconte requests go through
 * `/api/arconte/[...path]/route.ts`, which forwards to `/api/v1/arconte/...` of the Rust API
 * (T39, ADR-0001 D45) with the session cookie.
 *
 * The DTOs are NOT hand-written: they are the `#[typeshare]` types of `vantegrate-core-types`
 * (`backend/crates/vantegrate-core-types/src/arconte.rs`) generated into `@vantegrate/api-types`
 * (AGENTS.md rule 3). The aliases below keep the names the page and its components already use.
 * Costs (`costo_usd`, `costUsd`) are decimal strings, never numbers.
 *
 *   - `backend.ts`  — contract aliases + error class (this file).
 *   - `api.ts`      — the `call<T>` helper + named `arconteApi` exports.
 */

import type {
  ArconteProcessing,
  ArconteProcessRequest,
  ArconteProcessResponse,
  ArconteResult,
  ArconteRunDetail,
  ArconteRunListItem,
  ArconteRunResultRow,
  ArconteRunsResponse,
} from '@vantegrate/api-types';

/**
 * typeshare emits `Option<T>` as `field?: T` while the Rust API always sends `null`
 * (known gap, L126). The UI components read `T | null`, so the view types below are the
 * generated ones with every optional member required as `T | null`: derived, not re-declared.
 */
type NullableOptionals<T> = {
  [K in keyof T]-?: undefined extends T[K] ? Exclude<T[K], undefined> | null : T[K];
};

/** Body of `POST /api/v1/arconte/process` (1..4 model ids). */
export type ProcessRequest = ArconteProcessRequest;
/** Per-model metrics; costs are decimal strings. */
export type ProcessingMetrics = NullableOptionals<ArconteProcessing>;
/**
 * One model's outcome. `error` is `{ code, message }` for the components (the API sends the
 * message as a plain string; see `adaptRunResponse`), `null` when the model succeeded.
 */
export type ProcessResultItem = Omit<ArconteResult, 'documento' | 'error' | 'procesamiento'> & {
  documento: unknown;
  error: { code: string; message: string } | null;
  procesamiento: ProcessingMetrics;
};
/** Response of `POST /api/v1/arconte/process`. */
export type RunResponse = Omit<ArconteProcessResponse, 'results'> & { results: ProcessResultItem[] };
/** One row of the run history. */
export type RunListItem = ArconteRunListItem;
/** Response of `GET /api/v1/arconte/runs`. */
export type RunsResponse = ArconteRunsResponse;
/** A stored per-model result inside a run detail. */
export type RunResultRow = NullableOptionals<ArconteRunResultRow>;
/** `GET /api/v1/arconte/runs/{runId}`. */
export type RunDetail = Omit<ArconteRunDetail, 'schemaHint' | 'results'> & {
  schemaHint: string | null;
  results: RunResultRow[];
};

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
