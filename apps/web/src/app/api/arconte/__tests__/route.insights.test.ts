import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';

vi.mock('next/headers', () => ({ cookies: vi.fn() }));
vi.mock('@/app/api/core/_shared', () => ({ authorizeCoreRequest: vi.fn() }));
vi.mock('@/core/auth/requireAppAccess', () => ({
  requireAppAccess: vi.fn().mockResolvedValue(undefined),
}));

import { authorizeCoreRequest } from '../../core/_shared';

const originalFetch = global.fetch;

describe('/api/arconte BFF: insights and settings (T10)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.BACK_URL = 'http://bravik-back:3000';
    (authorizeCoreRequest as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({
      ok: true,
      cookieHeader: 'vantegrate_session=valid-token',
    });
  });
  afterEach(() => {
    global.fetch = originalFetch;
    delete process.env.BACK_URL;
  });

  it('GET insights forwards the period to the Rust API with the session cookie and relays the figures', async () => {
    const figures = { days: 90, received: 3, series: [] };
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify(figures), { status: 200, headers: { 'content-type': 'application/json' } }),
    );
    global.fetch = fetchMock as unknown as typeof fetch;

    const { GET } = await import('../[...path]/route');
    const req = new NextRequest('http://localhost:3000/api/arconte/insights?days=90');
    const res = await GET(req as never, { params: Promise.resolve({ path: ['insights'] }) });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(figures);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(new URL(url).pathname).toBe('/api/v1/arconte/insights');
    expect(new URL(url).searchParams.get('days')).toBe('90');
    expect((init.method ?? 'GET').toUpperCase()).toBe('GET');
    expect(JSON.stringify(init.headers)).toContain('vantegrate_session=valid-token');
  });

  it('PUT settings relays the body and keeps the field pointers of a validation problem', async () => {
    const problem = {
      type: 'about:blank',
      title: 'Validation failed',
      status: 400,
      code: 'VALIDATION_ERROR',
      detail: 'Datos inválidos',
      errors: [{ pointer: '/timeoutSec', detail: 'Tiempo máximo de espera (s) debe ser un número entero entre 10 y 600.' }],
    };
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify(problem), {
        status: 400,
        headers: { 'content-type': 'application/problem+json' },
      }),
    );
    global.fetch = fetchMock as unknown as typeof fetch;

    const { PUT } = await import('../[...path]/route');
    const req = new NextRequest('http://localhost:3000/api/arconte/settings', {
      method: 'PUT',
      body: JSON.stringify({ timeoutSec: 5000 }),
    });
    const res = await PUT(req as never, { params: Promise.resolve({ path: ['settings'] }) });

    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.code).toBe('VALIDATION_ERROR');
    expect(body.message).toBe('Datos inválidos');
    expect(body.errors).toEqual(problem.errors);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(new URL(url).pathname).toBe('/api/v1/arconte/settings');
    expect(init.method).toBe('PUT');
    expect(init.body).toBe('{"timeoutSec":5000}');
  });
});
