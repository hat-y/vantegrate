/**
 * Tests for the browser-side Arconte client
 * (`src/custom/lib/arconte/api.ts`).
 *
 * The client wraps `/api/arconte/*` calls. The hard contract it must keep:
 *
 *   1. A 2xx response with valid JSON → return the parsed value.
 *   2. A 2xx response with an empty body → return `{}`.
 *   3. A 2xx response with non-JSON body (e.g. an HTML error page leaked
 *      through the proxy) → throw `ArconteApiError` carrying the response
 *      status. Without this, `JSON.parse` throws a SyntaxError that bubbles
 *      up unhandled into the React effect.
 *   4. A non-2xx response → throw `ArconteApiError` with the status.
 *   5. The path is encoded into the `/api/arconte/<path>` catch-all segment.
 *   6. POST requests send `Content-Type: application/json` and a JSON body.
 *
 * We mock `globalThis.fetch` and `globalThis.window.location` and assert
 * behaviour via `arconteApi.process(req)` (the only public method).
 *
 * NOTE: this file deliberately does NOT use the `@vitest-environment jsdom`
 * annotation that some other tests in this repo use — jsdom is not a
 * dependency of this project, and stubbing `window.location` via
 * `vi.stubGlobal` is enough for our needs.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { arconteApi, ArconteApiError } from '../api';

const originalFetch = globalThis.fetch;
const ORIGINAL_WINDOW = (globalThis as unknown as { window?: unknown }).window;

function makeResponse(body: string, init?: { status?: number; contentType?: string }): Response {
  const status = init?.status ?? 200;
  const headers = new Headers();
  if (init?.contentType) headers.set('Content-Type', init?.contentType);
  return new Response(body, { status, headers });
}

describe('arconte client api', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // The api helper resolves the request URL against `window.location.origin`.
    // In the node test environment, `window` is undefined; stub it.
    (globalThis as unknown as { window: { location: { origin: string } } }).window = {
      location: { origin: 'http://localhost:3000' },
    };
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    if (ORIGINAL_WINDOW === undefined) {
      delete (globalThis as unknown as { window?: unknown }).window;
    } else {
      (globalThis as unknown as { window: unknown }).window = ORIGINAL_WINDOW;
    }
    vi.restoreAllMocks();
  });

  it('returns parsed JSON for a 2xx JSON response', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      makeResponse(
        JSON.stringify({
          ok: true,
          runId: '0192f0a0-7b1e-7c4b-8a52-0d3f9a1b2c3d',
          results: [
            {
              ok: true,
              modelo: 'google/gemini-3.1-flash-lite',
              documento: { total: 123 },
              error: null,
              isError: false,
              procesamiento: {
                modelo: 'google/gemini-3.1-flash-lite',
                tipo_archivo: 'application/pdf',
                tokens_entrada: 100,
                tokens_salida: 50,
                costo_usd: '0.00100000',
                costo_por_1000_docs_usd: '1.00000000',
                latencia_ms: 800,
              },
            },
          ],
        }),
        { status: 200, contentType: 'application/json' },
      ),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const res = await arconteApi.process({
      base64: 'abc',
      mime: 'application/pdf',
      models: ['google/gemini-3.1-flash-lite'],
    });
    expect(res.ok).toBe(true);
    expect(res.runId).toBe('0192f0a0-7b1e-7c4b-8a52-0d3f9a1b2c3d');
    expect(res.results[0]?.procesamiento.costo_usd).toBe('0.00100000');
    expect(res.results).toHaveLength(1);
  });

  it('returns {} for a 2xx response with an empty body', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      makeResponse('', { status: 200, contentType: 'application/json' }),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const res = await arconteApi.process({
      base64: 'abc',
      mime: 'application/pdf',
      models: ['m1'],
    });
    expect(res).toEqual({});
  });

  it('throws ArconteApiError with the status when a 2xx body is not valid JSON', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      makeResponse('<!DOCTYPE html><html><body>oops</body></html>', {
        status: 200,
        contentType: 'application/json',
      }),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await expect(
      arconteApi.process({ base64: 'abc', mime: 'application/pdf', models: ['m1'] }),
    ).rejects.toBeInstanceOf(ArconteApiError);
  });

  it('throws ArconteApiError carrying the status on non-2xx', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      makeResponse(JSON.stringify({ error: 'unauthorized' }), {
        status: 401,
        contentType: 'application/json',
      }),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    let caught: unknown;
    try {
      await arconteApi.process({ base64: 'abc', mime: 'application/pdf', models: ['m1'] });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(ArconteApiError);
    expect((caught as ArconteApiError).status).toBe(401);
  });

  it('encodes the path into /api/arconte/process', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      makeResponse(JSON.stringify({ ok: true, run_id: 'r', results: [] }), {
        status: 200,
        contentType: 'application/json',
      }),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await arconteApi.process({ base64: 'abc', mime: 'application/pdf', models: ['m1'] });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const calledUrl = fetchMock.mock.calls[0]?.[0] as string;
    expect(calledUrl).toContain('/api/arconte/process');
  });

  it('stamps Content-Type: application/json and JSON-stringifies the body on POST', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      makeResponse(JSON.stringify({ ok: true, run_id: 'r', results: [] }), {
        status: 200,
        contentType: 'application/json',
      }),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await arconteApi.process({
      base64: 'aGVsbG8=',
      mime: 'application/pdf',
      models: ['m1', 'm2'],
      prompt: 'custom prompt',
      schemaHint: '{"foo":"bar"}',
    });

    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    expect(init.method).toBe('POST');
    const headers = init.headers as Record<string, string>;
    expect(headers['Content-Type']).toBe('application/json');
    expect(init.cache).toBe('no-store');
    const body = JSON.parse(init.body as string);
    expect(body.base64).toBe('aGVsbG8=');
    expect(body.mime).toBe('application/pdf');
    expect(body.models).toEqual(['m1', 'm2']);
    expect(body.prompt).toBe('custom prompt');
    expect(body.schemaHint).toBe('{"foo":"bar"}');
  });

  it('returns the rawBody when the upstream returns non-JSON on non-2xx', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      makeResponse('Bad Gateway from upstream', {
        status: 502,
        contentType: 'text/html',
      }),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    let caught: unknown;
    try {
      await arconteApi.process({ base64: 'abc', mime: 'application/pdf', models: ['m1'] });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(ArconteApiError);
    expect((caught as ArconteApiError).status).toBe(502);
    expect((caught as ArconteApiError).rawBody).toBe('Bad Gateway from upstream');
  });

  // ── T-041: listRuns + getRun ─────────────────────────────────────

  // ── T-041: listRuns + getRun ─────────────────────────────────────

  it('listRuns returns parsed { runs } array', async () => {
    const runs = [
      { id: '1', runId: 'abc', runTs: '2026-01-01T00:00:00Z', models: ['m1'], createdBy: 'u1' },
      { id: '2', runId: 'def', runTs: '2026-01-02T00:00:00Z', models: ['m2'], createdBy: 'u1' },
    ];
    const fetchMock = vi.fn().mockResolvedValue(
      makeResponse(JSON.stringify({ runs }), { status: 200, contentType: 'application/json' }),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const res = await arconteApi.listRuns();
    expect(res.runs).toHaveLength(2);
    expect(res.runs[0].runId).toBe('abc');
  });

  it('listRuns passes limit as a query param', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      makeResponse(JSON.stringify({ runs: [] }), { status: 200, contentType: 'application/json' }),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await arconteApi.listRuns({ limit: 5 });

    const calledUrl = fetchMock.mock.calls[0]?.[0] as string;
    expect(calledUrl).toContain('limit=5');
  });

  it('getRun returns a RunDetail on 200', async () => {
    const detail = {
      id: '1',
      runId: 'r-1',
      runTs: '2026-01-01T00:00:00Z',
      models: ['m1'],
      createdBy: 'u1',
      prompt: 'Extract…',
      schemaHint: null,
      results: [
        { id: '101', model: 'm1', response: { total: 99 }, latencyMs: 500, promptTokens: 10, completionTokens: 5, costUsd: 0.001, isError: false },
      ],
    };
    const fetchMock = vi.fn().mockResolvedValue(
      makeResponse(JSON.stringify(detail), { status: 200, contentType: 'application/json' }),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const res = await arconteApi.getRun('r-1');
    expect(res).not.toBeNull();
    expect(res!.runId).toBe('r-1');
    expect(res!.results).toHaveLength(1);
    expect(res!.prompt).toBe('Extract…');
  });

  it('getRun returns null on 404 (run deleted or never existed)', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      makeResponse('Not Found', { status: 404, contentType: 'text/plain' }),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const res = await arconteApi.getRun('missing');
    expect(res).toBeNull();
  });

  it('getRun throws ArconteApiError on non-404 non-2xx (e.g. 500)', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      makeResponse('Internal Server Error', { status: 500, contentType: 'text/plain' }),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await expect(arconteApi.getRun('r-1')).rejects.toBeInstanceOf(ArconteApiError);
  });
    });
