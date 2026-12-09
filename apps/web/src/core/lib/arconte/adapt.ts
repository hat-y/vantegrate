/**
 * Adapters from the generated Arconte DTOs (`@vantegrate/api-types`) to the view types of
 * `backend.ts` that the page components read. They only fill the `null`s typeshare leaves out
 * (`field?: T`) and wrap a failed model's message; no value is computed or reformatted.
 */

import type {
  ArconteProcessResponse,
  ArconteResult,
  ArconteRunDetail,
  ArconteRunResultRow,
} from '@vantegrate/api-types';
import type {
  ProcessResultItem,
  RunDetail,
  RunResponse,
  RunResultRow,
} from './backend';

/** Code the UI gives to a per-model failure (the API sends only the message). */
export const MODEL_ERROR_CODE = 'ARCONTE_MODEL_ERROR';

function adaptResult(r: ArconteResult): ProcessResultItem {
  const p = r.procesamiento;
  return {
    ok: r.ok,
    modelo: r.modelo,
    isError: r.isError,
    documento: r.documento ?? null,
    error: r.error ? { code: MODEL_ERROR_CODE, message: r.error } : null,
    procesamiento: {
      modelo: p.modelo,
      tipo_archivo: p.tipo_archivo,
      tokens_entrada: p.tokens_entrada ?? null,
      tokens_salida: p.tokens_salida ?? null,
      costo_usd: p.costo_usd ?? null,
      costo_por_1000_docs_usd: p.costo_por_1000_docs_usd ?? null,
      latencia_ms: p.latencia_ms ?? null,
    },
  };
}

/** A body without a `results` array (the empty-body default of `call`) is returned untouched. */
export function adaptRunResponse(raw: ArconteProcessResponse): RunResponse {
  if (!Array.isArray(raw?.results)) return raw as unknown as RunResponse;
  return { ...raw, results: raw.results.map(adaptResult) };
}

function adaptRow(r: ArconteRunResultRow): RunResultRow {
  return {
    ...r,
    response: r.response ?? null,
    error: r.error ?? null,
    latencyMs: r.latencyMs ?? null,
    promptTokens: r.promptTokens ?? null,
    completionTokens: r.completionTokens ?? null,
    costUsd: r.costUsd ?? null,
  };
}

export function adaptRunDetail(raw: ArconteRunDetail): RunDetail {
  if (!Array.isArray(raw?.results)) return raw as unknown as RunDetail;
  return {
    ...raw,
    schemaHint: raw.schemaHint ?? null,
    results: raw.results.map(adaptRow),
  };
}
