import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';

vi.mock('server-only', () => ({}));

vi.mock('next/headers', () => ({
  cookies: vi.fn(),
}));

import { GET } from './route';

const cookiesMock = (await import('next/headers')).cookies as unknown as ReturnType<typeof vi.fn>;

const FETCH_ENV_KEYS = ['BACK_URL', 'BRAVIK_BACK_URL', 'BRAVIK_API_URL'] as const;

const ORIGINAL_ENV: Record<string, string | undefined> = {};

function clearEnvKeys(): void {
  for (const key of FETCH_ENV_KEYS) {
    ORIGINAL_ENV[key] = process.env[key];
    delete process.env[key];
  }
}

function restoreEnvKeys(): void {
  for (const key of FETCH_ENV_KEYS) {
    const original = ORIGINAL_ENV[key];
    if (typeof original === 'string') {
      process.env[key] = original;
    } else {
      delete process.env[key];
    }
  }
}

function mockCookies(value: string | undefined) {
  return {
    get: vi.fn((name: string) => {
      if (name === 'vantegrate_session' && value) {
        return { value };
      }
      return undefined;
    }),
  };
}

function makeMeRequest(rawCookie: string | null): Request {
  const headers: Record<string, string> = {};
  if (rawCookie !== null) headers.cookie = rawCookie;
  return new Request('http://localhost:3000/api/auth/me', {
    method: 'GET',
    headers,
  });
}

describe('/api/auth/me BFF', () => {
  beforeEach(() => {
    clearEnvKeys();
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    restoreEnvKeys();
  });

  it('returns 401 when no session cookie is set', async () => {
    cookiesMock.mockResolvedValue(mockCookies(undefined));
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const res = await GET(makeMeRequest(null));
    expect(res.status).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('forwards the raw Cookie header to the upstream (no Authorization)', async () => {
    process.env.BACK_URL = 'http://localhost:3001';
    cookiesMock.mockResolvedValue(mockCookies('access.jwt.token'));
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ user: { username: 'alice', role: 'user', displayName: 'Alice' } }),
      text: async () => '',
    })) as unknown as ReturnType<typeof vi.fn>;
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const res = await GET(
      makeMeRequest('vantegrate_session=access.jwt.token; vantegrate_refresh=refresh.jwt'),
    );
    expect(res.status).toBe(200);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const url = fetchMock.mock.calls[0]?.[0] as string;
    expect(url).toBe('http://localhost:3001/api/auth/me');
    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    const headers = init.headers as Record<string, string>;
    expect(headers.Cookie).toBe(
      'vantegrate_session=access.jwt.token; vantegrate_refresh=refresh.jwt',
    );
    expect(headers.Authorization).toBeUndefined();
  });

  it('returns 502 when the upstream is unreachable', async () => {
    process.env.BACK_URL = 'http://localhost:3001';
    cookiesMock.mockResolvedValue(mockCookies('access.jwt.token'));
    const fetchMock = vi.fn(async () => {
      throw new Error('ECONNREFUSED');
    }) as unknown as ReturnType<typeof vi.fn>;
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const res = await GET(makeMeRequest('vantegrate_session=access.jwt.token'));
    expect(res.status).toBe(502);
    const body = (await res.json()) as { error: string };
    expect(body.error).toMatch(/no disponible/i);
  });

  it('mirrors upstream 401/403 with the upstream body', async () => {
    process.env.BACK_URL = 'http://localhost:3001';
    cookiesMock.mockResolvedValue(mockCookies('access.jwt.token'));
    const fetchMock = vi.fn(async () => ({
      ok: false,
      status: 401,
      json: async () => ({ message: 'No autorizado.' }),
      text: async () => '',
    })) as unknown as ReturnType<typeof vi.fn>;
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const res = await GET(makeMeRequest('vantegrate_session=access.jwt.token'));
    expect(res.status).toBe(401);
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe('No autorizado.');
  });

  it('sets Cache-Control: no-store on successful responses', async () => {
    process.env.BACK_URL = 'http://localhost:3001';
    cookiesMock.mockResolvedValue(mockCookies('access.jwt.token'));
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ user: {} }),
      text: async () => '',
    })) as unknown as ReturnType<typeof vi.fn>;
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const res = await GET(makeMeRequest('vantegrate_session=access.jwt.token'));
    expect(res.headers.get('Cache-Control')).toBe('no-store');
  });

  it('uses BACK_URL when set', async () => {
    process.env.BACK_URL = 'http://localhost:9999';
    cookiesMock.mockResolvedValue(mockCookies('access.jwt.token'));
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({}),
      text: async () => '',
    })) as unknown as ReturnType<typeof vi.fn>;
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await GET(makeMeRequest('vantegrate_session=access.jwt.token'));
    const url = fetchMock.mock.calls[0]?.[0] as string;
    expect(url).toBe('http://localhost:9999/api/auth/me');
  });
});

