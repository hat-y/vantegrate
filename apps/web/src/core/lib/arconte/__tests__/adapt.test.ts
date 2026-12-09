import { describe, expect, it } from 'vitest';
import type { ArconteProcessResponse, ArconteRunDetail } from '@vantegrate/api-types';
import { MODEL_ERROR_CODE, adaptRunDetail, adaptRunResponse } from '../adapt';

const RUN_ID = '0192f0a0-7b1e-7c4b-8a52-0d3f9a1b2c3d';

// The exact JSON the Rust API sends (T39): optional members arrive as `null`, costs as strings.
const processResponse = (): ArconteProcessResponse =>
  JSON.parse(`{
    "ok": true,
    "runId": "${RUN_ID}",
    "results": [
      {"ok": true, "modelo": "m/a", "documento": {"total": 12.5}, "error": null, "isError": false,
       "procesamiento": {"modelo": "m/a", "tipo_archivo": "pdf", "tokens_entrada": 120,
         "tokens_salida": 30, "costo_usd": "0.00120000", "costo_por_1000_docs_usd": "1.20000000",
         "latencia_ms": 850}},
      {"ok": false, "modelo": "m/b", "documento": null, "error": "n8n returned HTTP 500", "isError": true,
       "procesamiento": {"modelo": "m/b", "tipo_archivo": "application/pdf", "tokens_entrada": null,
         "tokens_salida": null, "costo_usd": null, "costo_por_1000_docs_usd": null, "latencia_ms": null}}
    ]
  }`);

describe('adaptRunResponse', () => {
  it('keeps a successful model as is and costs as the decimal strings the API sent', () => {
    const out = adaptRunResponse(processResponse());
    expect(out.runId).toBe(RUN_ID);
    const ok = out.results[0]!;
    expect(ok.ok).toBe(true);
    expect(ok.documento).toEqual({ total: 12.5 });
    expect(ok.error).toBeNull();
    expect(ok.procesamiento).toEqual({
      modelo: 'm/a',
      tipo_archivo: 'pdf',
      tokens_entrada: 120,
      tokens_salida: 30,
      costo_usd: '0.00120000',
      costo_por_1000_docs_usd: '1.20000000',
      latencia_ms: 850,
    });
  });

  it('wraps the message of a failed model so it renders, and keeps its null metrics', () => {
    const failed = adaptRunResponse(processResponse()).results[1]!;
    expect(failed.ok).toBe(false);
    expect(failed.isError).toBe(true);
    expect(failed.documento).toBeNull();
    expect(failed.error).toEqual({ code: MODEL_ERROR_CODE, message: 'n8n returned HTTP 500' });
    expect(failed.procesamiento.costo_usd).toBeNull();
    expect(failed.procesamiento.latencia_ms).toBeNull();
  });

  it('turns members typeshare declares optional but the API omits into null', () => {
    const raw = processResponse();
    delete (raw.results[1]!.procesamiento as { latencia_ms?: unknown }).latencia_ms;
    expect(adaptRunResponse(raw).results[1]!.procesamiento.latencia_ms).toBeNull();
  });

  it('returns a body without results untouched (empty-body default of the fetch helper)', () => {
    const empty = {} as ArconteProcessResponse;
    expect(adaptRunResponse(empty)).toBe(empty);
  });
});

describe('adaptRunDetail', () => {
  const detail = (): ArconteRunDetail =>
    JSON.parse(`{
      "id": "${RUN_ID}", "runId": "${RUN_ID}", "runTs": "2026-01-02T03:04:05.678Z",
      "prompt": "", "schemaHint": null, "models": ["m/a", "m/b"], "createdBy": "u1",
      "createdAt": "2026-01-02T03:04:06.000Z",
      "results": [
        {"resultId": "r1", "model": "m/a", "response": {"total": 1}, "error": null, "latencyMs": 850,
         "promptTokens": 120, "completionTokens": 30, "costUsd": "0.00120000", "isError": false,
         "createdAt": "2026-01-02T03:04:06.000Z"},
        {"resultId": "r2", "model": "m/b", "response": null, "error": "rate limited", "latencyMs": null,
         "promptTokens": null, "completionTokens": null, "costUsd": null, "isError": true,
         "createdAt": "2026-01-02T03:04:06.000Z"}
      ]
    }`);

  it('keeps the stored rows in order with their decimal cost string', () => {
    const out = adaptRunDetail(detail());
    expect(out.results.map((r) => r.model)).toEqual(['m/a', 'm/b']);
    expect(out.results[0]).toMatchObject({ costUsd: '0.00120000', latencyMs: 850, isError: false });
    expect(out.results[1]).toMatchObject({ response: null, error: 'rate limited', isError: true });
    expect(out.schemaHint).toBeNull();
  });

  it('fills omitted optional members with null', () => {
    const raw = detail();
    delete (raw as { schemaHint?: unknown }).schemaHint;
    delete (raw.results[1] as { costUsd?: unknown }).costUsd;
    const out = adaptRunDetail(raw);
    expect(out.schemaHint).toBeNull();
    expect(out.results[1]!.costUsd).toBeNull();
  });
});
