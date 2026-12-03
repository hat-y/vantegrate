import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';

vi.mock('server-only', () => ({}));

vi.mock('next/headers', () => ({
  cookies: vi.fn(),
}));

vi.mock('@/core/auth/jwt', () => ({
  verifyToken: vi.fn(),
  signToken: vi.fn(() => 'unused'),
}));

import { POST } from './route';
import {
  SESSION_COOKIE_NAME,
  REFRESH_COOKIE_NAME,
  buildSessionCookieOptions,
  buildRefreshCookieOptions,
  sessionTtlSeconds,
} from '@/core/auth/session-cookie';

const FETCH_ENV_KEYS = [
  'BACK_URL',
  'BRAVIK_BACK_URL',
  'CHAT_BACKEND_URL',
] as const;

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

function makeRefreshRequest(): Request {
  return new Request('http://localhost:3000/api/auth/refresh', {
    method: 'POST',
  });
}

function mockCookies(refreshValue: string | null) {
  const cookieStore = {
    get: vi.fn((name: string) => {
      if (name === REFRESH_COOKIE_NAME && refreshValue) {
        return { value: refreshValue };
      }
      return undefined;
    }),
  };
  (globalThis as { cookiesMock?: unknown }).cookiesMock = cookieStore;
  return cookieStore;
}

const cookiesMock = (await import('next/headers')).cookies as unknown as ReturnType<typeof vi.fn>;

describe('/api/auth/refresh BFF', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    clearEnvKeys();
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    restoreEnvKeys();
  });

  describe('envelope: missing refresh cookie', () => {
    it('returns 401 when no refresh cookie is present', async () => {
      cookiesMock.mockResolvedValue(mockCookies(null));
      const fetchMock = vi.fn();
      globalThis.fetch = fetchMock as unknown as typeof fetch;

      const res = await POST(makeRefreshRequest());
      expect(res.status).toBe(401);
      const body = (await res.json()) as { error: string };
      expect(body.error).toMatch(/refresh/i);
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  describe('happy path', () => {
    it('forwards the refresh cookie and sets both cookies on the response', async () => {
      const newAccess = 'rotated.access.jwt';
      const newRefresh = 'rotated.refresh.jwt';
      cookiesMock.mockResolvedValue(mockCookies('old.refresh.jwt'));
      fetchMock = vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          accessToken: newAccess,
          refreshToken: newRefresh,
          expiresIn: 900,
        }),
        text: async () => '',
      })) as unknown as ReturnType<typeof vi.fn>;
      globalThis.fetch = fetchMock as unknown as typeof fetch;

      const res = await POST(makeRefreshRequest());
      expect(res.status).toBe(200);

      const body = (await res.json()) as { success: boolean; expiresIn: number };
      expect(body.success).toBe(true);
      expect(body.expiresIn).toBe(900);

      // Both cookies set.
      const setCookie = res.headers.getSetCookie?.() ?? [];
      const sessionLine = setCookie.find((line) => line.startsWith(`${SESSION_COOKIE_NAME}=`));
      const refreshLine = setCookie.find((line) => line.startsWith(`${REFRESH_COOKIE_NAME}=`));
      expect(sessionLine).toBeDefined();
      expect(refreshLine).toBeDefined();
      expect(sessionLine).toContain(`=${newAccess}`);
      expect(refreshLine).toContain(`=${newRefresh}`);

      // Upstream was called with the refresh cookie + body fallback.
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
      const headers = init.headers as Record<string, string>;
      expect(headers.Cookie).toBe(`${REFRESH_COOKIE_NAME}=old.refresh.jwt`);
      const body_ = JSON.parse(init.body as string) as { refreshToken: string };
      expect(body_.refreshToken).toBe('old.refresh.jwt');
    });

    it('falls back to sessionTtlSeconds when the upstream omits expiresIn', async () => {
      cookiesMock.mockResolvedValue(mockCookies('old.refresh.jwt'));
      fetchMock = vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          accessToken: 'a',
          refreshToken: 'r',
        }),
        text: async () => '',
      })) as unknown as ReturnType<typeof vi.fn>;
      globalThis.fetch = fetchMock as unknown as typeof fetch;

      const res = await POST(makeRefreshRequest());
      expect(res.status).toBe(200);
      const body = (await res.json()) as { expiresIn: number };
      expect(body.expiresIn).toBe(sessionTtlSeconds());
    });
  });

  describe('upstream 401/403', () => {
    it('clears both cookies and returns 401 when upstream says 401', async () => {
      cookiesMock.mockResolvedValue(mockCookies('old.refresh.jwt'));
      fetchMock = vi.fn(async () => ({
        ok: false,
        status: 401,
        json: async () => ({ error: 'invalid refresh' }),
        text: async () => 'invalid refresh',
      })) as unknown as ReturnType<typeof vi.fn>;
      globalThis.fetch = fetchMock as unknown as typeof fetch;

      const res = await POST(makeRefreshRequest());
      expect(res.status).toBe(401);

      const setCookie = res.headers.getSetCookie?.() ?? [];
      const sessionLine = setCookie.find((line) => line.startsWith(`${SESSION_COOKIE_NAME}=`));
      const refreshLine = setCookie.find((line) => line.startsWith(`${REFRESH_COOKIE_NAME}=`));
      expect(sessionLine).toBeDefined();
      expect(refreshLine).toBeDefined();
      expect(sessionLine).toContain('Max-Age=0');
      expect(refreshLine).toContain('Max-Age=0');
    });

    it('clears both cookies when upstream returns 403', async () => {
      cookiesMock.mockResolvedValue(mockCookies('old.refresh.jwt'));
      fetchMock = vi.fn(async () => ({
        ok: false,
        status: 403,
        json: async () => ({ error: 'forbidden' }),
        text: async () => 'forbidden',
      })) as unknown as ReturnType<typeof vi.fn>;
      globalThis.fetch = fetchMock as unknown as typeof fetch;

      const res = await POST(makeRefreshRequest());
      expect(res.status).toBe(401);
    });
  });

  describe('upstream 5xx', () => {
    it('returns 502 when upstream returns 502', async () => {
      cookiesMock.mockResolvedValue(mockCookies('old.refresh.jwt'));
      fetchMock = vi.fn(async () => ({
        ok: false,
        status: 502,
        json: async () => ({ error: 'upstream down' }),
        text: async () => 'upstream down',
      })) as unknown as ReturnType<typeof vi.fn>;
      globalThis.fetch = fetchMock as unknown as typeof fetch;

      const res = await POST(makeRefreshRequest());
      expect(res.status).toBe(502);
    });

    it('returns 502 when upstream returns 500', async () => {
      cookiesMock.mockResolvedValue(mockCookies('old.refresh.jwt'));
      fetchMock = vi.fn(async () => ({
        ok: false,
        status: 500,
        json: async () => ({ error: 'oops' }),
        text: async () => 'oops',
      })) as unknown as ReturnType<typeof vi.fn>;
      globalThis.fetch = fetchMock as unknown as typeof fetch;

      const res = await POST(makeRefreshRequest());
      expect(res.status).toBe(502);
    });
  });

  describe('upstream URL resolution', () => {
    it('uses BACK_URL when set', async () => {
      process.env.BACK_URL = 'http://localhost:3001';
      cookiesMock.mockResolvedValue(mockCookies('old.refresh.jwt'));
      fetchMock = vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => ({ accessToken: 'a', refreshToken: 'r' }),
        text: async () => '',
      })) as unknown as ReturnType<typeof vi.fn>;
      globalThis.fetch = fetchMock as unknown as typeof fetch;

      await POST(makeRefreshRequest());
      const url = fetchMock.mock.calls[0]?.[0] as string;
      expect(url).toBe('http://localhost:3001/api/auth/refresh');
    });

    it('falls back to BRAVIK_BACK_URL when BACK_URL is unset', async () => {
      process.env.BRAVIK_BACK_URL = 'http://localhost:3002';
      cookiesMock.mockResolvedValue(mockCookies('old.refresh.jwt'));
      fetchMock = vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => ({ accessToken: 'a', refreshToken: 'r' }),
        text: async () => '',
      })) as unknown as ReturnType<typeof vi.fn>;
      globalThis.fetch = fetchMock as unknown as typeof fetch;

      await POST(makeRefreshRequest());
      const url = fetchMock.mock.calls[0]?.[0] as string;
      expect(url.startsWith('http://localhost:3002/api/auth/refresh')).toBe(true);
    });

    it('falls back to CHAT_BACKEND_URL when only the legacy alias is set', async () => {
      process.env.CHAT_BACKEND_URL = 'http://localhost:3003';
      cookiesMock.mockResolvedValue(mockCookies('old.refresh.jwt'));
      fetchMock = vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => ({ accessToken: 'a', refreshToken: 'r' }),
        text: async () => '',
      })) as unknown as ReturnType<typeof vi.fn>;
      globalThis.fetch = fetchMock as unknown as typeof fetch;

      await POST(makeRefreshRequest());
      const url = fetchMock.mock.calls[0]?.[0] as string;
      expect(url.startsWith('http://localhost:3003/api/auth/refresh')).toBe(true);
    });

    it('defaults to http://localhost:3001 when no env var is set', async () => {
      cookiesMock.mockResolvedValue(mockCookies('old.refresh.jwt'));
      fetchMock = vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => ({ accessToken: 'a', refreshToken: 'r' }),
        text: async () => '',
      })) as unknown as ReturnType<typeof vi.fn>;
      globalThis.fetch = fetchMock as unknown as typeof fetch;

      await POST(makeRefreshRequest());
      const url = fetchMock.mock.calls[0]?.[0] as string;
      expect(url.startsWith('http://localhost:3001/api/auth/refresh')).toBe(true);
    });
  });

  describe('cookie helpers remain byte-equivalent', () => {
    it('buildSessionCookieOptions is invoked when mirroring the rotated access token', async () => {
      cookiesMock.mockResolvedValue(mockCookies('old.refresh.jwt'));
      fetchMock = vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => ({ accessToken: 'a', refreshToken: 'r' }),
        text: async () => '',
      })) as unknown as ReturnType<typeof vi.fn>;
      globalThis.fetch = fetchMock as unknown as typeof fetch;

      const res = await POST(makeRefreshRequest());
      const setCookie = res.headers.getSetCookie?.() ?? [];
      const combined = setCookie.join('\n');
      const expected = buildSessionCookieOptions();
      expect(combined).toContain(`Max-Age=${expected.maxAge}`);
      expect(combined).toContain('HttpOnly');
    });

    it('buildRefreshCookieOptions is invoked when mirroring the rotated refresh token', async () => {
      cookiesMock.mockResolvedValue(mockCookies('old.refresh.jwt'));
      fetchMock = vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => ({ accessToken: 'a', refreshToken: 'r' }),
        text: async () => '',
      })) as unknown as ReturnType<typeof vi.fn>;
      globalThis.fetch = fetchMock as unknown as typeof fetch;

      const res = await POST(makeRefreshRequest());
      const setCookie = res.headers.getSetCookie?.() ?? [];
      const combined = setCookie.join('\n');
      const expected = buildRefreshCookieOptions();
      expect(combined).toContain(`Max-Age=${expected.maxAge}`);
    });
  });
});

