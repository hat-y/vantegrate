import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';

vi.mock('next/headers', () => ({
  cookies: vi.fn(),
}));

import { cookies } from 'next/headers';
import { backServerFetch, backServerFetchLegacy } from '@/core/lib/backServerFetch';

function okJson(body: unknown, init: { status?: number } = {}) {
  const text = body === undefined ? '' : JSON.stringify(body);
  return {
    ok: true,
    status: init.status ?? 200,
    headers: { get: (name: string) => (name === 'content-length' ? String(text.length) : null) },
    text: () => Promise.resolve(text),
    json: () => Promise.resolve(body),
  };
}

describe('backServerFetch', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (globalThis as { fetchMock?: unknown }).fetchMock = undefined;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('calls ${BACK_URL}/api/v1/leads with the Cookie header from the session cookie', async () => {
    (cookies as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({
      get: vi.fn().mockReturnValue({ value: 'session-token' }),
    });
    process.env.BACK_URL = 'http://localhost:3002';

    const fetchMock = vi.fn().mockResolvedValue(okJson({ items: [], total: 0 }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await backServerFetch<{ items: unknown[]; total: number }>('/leads?status=nuevo');

    expect(fetchMock.mock.calls[0]?.[0]).toBe('http://localhost:3002/api/v1/leads?status=nuevo');
    const headers = fetchMock.mock.calls[0]?.[1]?.headers as Record<string, string>;
    // Stage 7B-2: Cookie header replaces Authorization Bearer.
    expect(headers.Cookie).toBe('vantegrate_session=session-token');
    expect(headers.Authorization).toBeUndefined();
  });

  it('targets the Rust records route /api/v1/objects/Customer/records with Host and cookie', async () => {
    (cookies as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({
      get: vi.fn().mockReturnValue({ value: 'session-token' }),
    });
    process.env.BACK_URL = 'http://localhost:3002/api';
    const fetchMock = vi.fn().mockResolvedValue(okJson({ items: [] }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await backServerFetch('/objects/Customer/records?limit=5');

    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      'http://localhost:3002/api/v1/objects/Customer/records?limit=5',
    );
    const headers = fetchMock.mock.calls[0]?.[1]?.headers as Record<string, string>;
    expect(headers.Cookie).toBe('vantegrate_session=session-token');
  });

  it('backServerFetchLegacy keeps the /api prefix for non-v1 Rust routes', async () => {
    (cookies as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({
      get: vi.fn().mockReturnValue({ value: 't' }),
    });
    process.env.BACK_URL = 'http://localhost:3002';
    const fetchMock = vi.fn().mockResolvedValue(okJson({ items: [] }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await backServerFetchLegacy('/assistant-runtime-configs');

    expect(fetchMock.mock.calls[0]?.[0]).toBe('http://localhost:3002/api/assistant-runtime-configs');
  });

  it('omits Cookie header when no session cookie is present', async () => {
    (cookies as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({
      get: vi.fn().mockReturnValue(undefined),
    });
    process.env.BACK_URL = 'http://localhost:3002';

    const fetchMock = vi.fn().mockResolvedValue(okJson({ items: [], total: 0 }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await backServerFetch<{ items: unknown[]; total: number }>('/products');

    const headers = fetchMock.mock.calls[0]?.[1]?.headers as Record<string, string>;
    expect(headers.Cookie).toBeUndefined();
    expect(headers.Authorization).toBeUndefined();
  });

  it('preserves a JSON body and content type for PATCH requests', async () => {
    (cookies as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({
      get: vi.fn().mockReturnValue({ value: 'session-token' }),
    });
    process.env.BACK_URL = 'http://localhost:3002';
    const body = JSON.stringify({ enabled: true });
    const fetchMock = vi.fn().mockResolvedValue(okJson({}));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await backServerFetch('/assistant-runtime-config', {
      method: 'PATCH',
      body,
    });

    expect(fetchMock).toHaveBeenCalledWith(
      'http://localhost:3002/api/v1/assistant-runtime-config',
      expect.objectContaining({
        method: 'PATCH',
        body,
        cache: 'no-store',
        headers: expect.objectContaining({
          'Content-Type': 'application/json',
          Cookie: 'vantegrate_session=session-token',
        }),
      }),
    );
    const headers = fetchMock.mock.calls[0]?.[1]?.headers as Record<string, string>;
    expect(headers.Authorization).toBeUndefined();
  });

  it('omits content type for bodyless POST requests while retaining method, auth, and cache', async () => {
    (cookies as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({
      get: vi.fn().mockReturnValue({ value: 'session-token' }),
    });
    process.env.BACK_URL = 'http://localhost:3002';
    const fetchMock = vi.fn().mockResolvedValue(okJson({}));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await backServerFetch('/assistant-runtime-config/publish', { method: 'POST' });

    expect(fetchMock).toHaveBeenCalledWith(
      'http://localhost:3002/api/v1/assistant-runtime-config/publish',
      expect.objectContaining({
        method: 'POST',
        cache: 'no-store',
        headers: expect.objectContaining({
          Cookie: 'vantegrate_session=session-token',
        }),
      }),
    );
    const headers = fetchMock.mock.calls[0]?.[1]?.headers as Record<string, string>;
    expect(headers['Content-Type']).toBeUndefined();
    expect(headers.Authorization).toBeUndefined();
  });

  it('honors an explicit content type when a body exists', async () => {
    (cookies as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({
      get: vi.fn().mockReturnValue({ value: 'session-token' }),
    });
    process.env.BACK_URL = 'http://localhost:3002';
    const body = 'custom payload';
    const fetchMock = vi.fn().mockResolvedValue(okJson({}));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await backServerFetch('/assistant-runtime-config', {
      method: 'POST',
      body,
      headers: { 'Content-Type': 'application/vnd.api+json' },
    });

    const headers = fetchMock.mock.calls[0]?.[1]?.headers as Record<string, string>;
    expect(headers['Content-Type']).toBe('application/vnd.api+json');
    expect(headers.Cookie).toBe('vantegrate_session=session-token');
  });

  it('returns undefined for 204 No Content (soft-delete / restore)', async () => {
    (cookies as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({
      get: vi.fn().mockReturnValue({ value: 'session-token' }),
    });
    process.env.BACK_URL = 'http://localhost:3002';
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 204,
      headers: { get: () => null },
      text: () => Promise.resolve(''),
    }) as unknown as typeof fetch;

    await expect(
      backServerFetch('/objects/Customer/records/rec-1/delete', { method: 'POST' }),
    ).resolves.toBeUndefined();
  });

  it('returns undefined for an empty 200 body', async () => {
    (cookies as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({
      get: vi.fn().mockReturnValue({ value: 'session-token' }),
    });
    process.env.BACK_URL = 'http://localhost:3002';
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      headers: { get: () => '0' },
      text: () => Promise.resolve(''),
    }) as unknown as typeof fetch;

    await expect(backServerFetch('/void')).resolves.toBeUndefined();
  });

  it('throws when the backend responds non-2xx', async () => {
    (cookies as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({
      get: vi.fn().mockReturnValue({ value: 'session-token' }),
    });
    process.env.BACK_URL = 'http://localhost:3002';
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 500,
      text: () => Promise.resolve('internal error'),
    }) as unknown as typeof fetch;

    await expect(backServerFetch('/orders')).rejects.toMatchObject({
      name: 'BackendError',
      status: 500,
      message: 'Ocurrió un error en el servidor. Intentá de nuevo.',
    });
  });
});

