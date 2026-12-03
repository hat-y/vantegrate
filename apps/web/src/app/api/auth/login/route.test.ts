import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';

vi.mock('server-only', () => ({}));

vi.mock('next/headers', () => ({
  cookies: vi.fn(),
}));

// The route dynamically imports `@/core/auth/jwt` to verify the upstream
// token before setting the session cookie. Mock it so the tests don't depend
// on JWT_SECRET being set in the runner environment, and so verifyToken
// returns a valid canonical claim shape for the synthetic upstream token.
vi.mock('@/core/auth/jwt', () => ({
  verifyToken: vi.fn(() => ({
    username: 'tester',
    role: 'user',
    displayName: 'Tester',
  })),
  signToken: vi.fn(() => 'unused'),
}));

import { POST } from './route';
import {
  SESSION_COOKIE_NAME,
  REFRESH_COOKIE_NAME,
  buildSessionCookieOptions,
  buildRefreshCookieOptions,
} from '@/core/auth/session-cookie';

type FetchCall = [unknown, RequestInit | undefined];

function makeLoginRequest(): Request {
  return new Request('http://localhost:3000/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'alice', password: 'hunter2' }),
  });
}

function capturedFetchUrl(fetchMock: ReturnType<typeof vi.fn>): string {
  const calls = fetchMock.mock.calls as unknown as FetchCall[];
  if (calls.length === 0) {
    throw new Error('fetch was not called by the route handler');
  }
  const target = calls[0][0];
  if (typeof target !== 'string') {
    throw new Error(
      `expected fetch to be called with a string URL, got ${typeof target}`,
    );
  }
  return target;
}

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

describe('/api/auth/login BFF — resolveBravikBaseUrl env precedence', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    clearEnvKeys();
    fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ token: 'fake.jwt.token' }),
      text: async () => '',
    })) as unknown as ReturnType<typeof vi.fn>;
    globalThis.fetch = fetchMock as unknown as typeof fetch;
  });

  afterEach(() => {
    vi.clearAllMocks();
    restoreEnvKeys();
  });

  it('uses BACK_URL=http://localhost:3001 (NOT the Next.js localhost:3000 default) when BACK_URL is set', async () => {
    process.env.BACK_URL = 'http://localhost:3001';

    const res = await POST(makeLoginRequest() as unknown as Parameters<typeof POST>[0]);
    expect(res.status).toBe(200);

    const url = capturedFetchUrl(fetchMock);
    expect(url.startsWith('http://localhost:3001/api/auth/login')).toBe(true);
    expect(url.startsWith('http://localhost:3000/api/auth/login')).toBe(false);
  });

  it('hits BACK_URL even when the legacy BRAVIK_BACK_URL and CHAT_BACKEND_URL are also set', async () => {
    process.env.BACK_URL = 'http://localhost:3001';
    process.env.BRAVIK_BACK_URL = 'http://localhost:3002';
    process.env.CHAT_BACKEND_URL = 'http://localhost:3003';

    const res = await POST(makeLoginRequest() as unknown as Parameters<typeof POST>[0]);
    expect(res.status).toBe(200);

    const url = capturedFetchUrl(fetchMock);
    expect(url.startsWith('http://localhost:3001/api/auth/login')).toBe(true);
  });

  it('falls back to BRAVIK_BACK_URL when BACK_URL is unset', async () => {
    process.env.BRAVIK_BACK_URL = 'http://localhost:3002';
    process.env.CHAT_BACKEND_URL = 'http://localhost:3003';

    const res = await POST(makeLoginRequest() as unknown as Parameters<typeof POST>[0]);
    expect(res.status).toBe(200);

    const url = capturedFetchUrl(fetchMock);
    expect(url.startsWith('http://localhost:3002/api/auth/login')).toBe(true);
  });

  it('falls back to CHAT_BACKEND_URL when only the legacy alias is set', async () => {
    process.env.CHAT_BACKEND_URL = 'http://localhost:3003';

    const res = await POST(makeLoginRequest() as unknown as Parameters<typeof POST>[0]);
    expect(res.status).toBe(200);

    const url = capturedFetchUrl(fetchMock);
    expect(url.startsWith('http://localhost:3003/api/auth/login')).toBe(true);
  });

  it('defaults to http://localhost:3001 when no env var is set', async () => {
    const res = await POST(makeLoginRequest() as unknown as Parameters<typeof POST>[0]);
    expect(res.status).toBe(200);

    const url = capturedFetchUrl(fetchMock);
    expect(url.startsWith('http://localhost:3001/api/auth/login')).toBe(true);
  });

  it('strips trailing slashes from BACK_URL before composing the upstream URL', async () => {
    process.env.BACK_URL = 'http://localhost:3001///';

    const res = await POST(makeLoginRequest() as unknown as Parameters<typeof POST>[0]);
    expect(res.status).toBe(200);

    const url = capturedFetchUrl(fetchMock);
    expect(url).toBe('http://localhost:3001/api/auth/login');
  });
});

describe('/api/auth/login BFF — cookie issuance', () => {
  let setMock: ReturnType<typeof vi.fn>;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    clearEnvKeys();
    setMock = vi.fn();
    // Provide a `cookies()` mock that returns a stub with a set() function
    // so the cookieStore usages in the route do not throw. The route does
    // not currently call cookies() on the login response (it uses
    // response.cookies.set), but consumers and the verifyToken guard do
    // not depend on this stub — it is here to keep the future compiler
    // happy if the route later reads the existing cookie.
    (globalThis as { cookiesMock?: unknown }).cookiesMock = setMock;
    fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ token: 'fake.jwt.token' }),
      text: async () => '',
    })) as unknown as ReturnType<typeof vi.fn>;
    globalThis.fetch = fetchMock as unknown as typeof fetch;
  });

  afterEach(() => {
    vi.clearAllMocks();
    restoreEnvKeys();
  });

  it('calls response.cookies.set twice: SESSION_COOKIE_NAME then REFRESH_COOKIE_NAME', async () => {
    const res = await POST(makeLoginRequest() as unknown as Parameters<typeof POST>[0]);
    expect(res.status).toBe(200);

    // The NextResponse.cookies.set function is not directly mockable from
    // here, so we reach into the response's headers. NextResponse stores
    // Set-Cookie headers as comma-separated entries; we check that both
    // cookie names appear in the Set-Cookie header string.
    const setCookie = res.headers.getSetCookie?.() ?? [];
    const combined =
      setCookie.length > 0
        ? setCookie.join('\n')
        : (res.headers.get('set-cookie') ?? '');

    expect(combined).toContain(`${SESSION_COOKIE_NAME}=`);
    expect(combined).toContain(`${REFRESH_COOKIE_NAME}=`);
  });

  it('uses buildSessionCookieOptions() for the session cookie', async () => {
    const res = await POST(makeLoginRequest() as unknown as Parameters<typeof POST>[0]);
    expect(res.status).toBe(200);

    const setCookie = res.headers.getSetCookie?.() ?? [];
    const combined = setCookie.join('\n');
    const sessionLine = setCookie.find((line) => line.startsWith(`${SESSION_COOKIE_NAME}=`));
    expect(sessionLine).toBeDefined();
    // buildSessionCookieOptions is the source of HttpOnly + Path=/ + SameSite=Lax.
    const expected = buildSessionCookieOptions();
    expect(combined).toContain('HttpOnly');
    expect(combined).toContain('Path=/');
    expect(combined).toContain('SameSite=lax');
    // maxAge is part of the Set-Cookie header (e.g. `Max-Age=3600`).
    expect(combined).toContain(`Max-Age=${expected.maxAge}`);
  });

  it('uses buildRefreshCookieOptions() for the refresh cookie', async () => {
    const res = await POST(makeLoginRequest() as unknown as Parameters<typeof POST>[0]);
    expect(res.status).toBe(200);

    const setCookie = res.headers.getSetCookie?.() ?? [];
    const combined = setCookie.join('\n');
    const refreshLine = setCookie.find((line) => line.startsWith(`${REFRESH_COOKIE_NAME}=`));
    expect(refreshLine).toBeDefined();

    const expected = buildRefreshCookieOptions();
    expect(combined).toContain('HttpOnly');
    expect(combined).toContain('Path=/');
    expect(combined).toContain('SameSite=lax');
    expect(combined).toContain(`Max-Age=${expected.maxAge}`);
  });

  it('uses accessToken + refreshToken when the upstream payload distinguishes them', async () => {
    // Override the upstream response to return the Stage 7B-2 split cookies.
    const distinctAccess = 'access.from.upstream';
    const distinctRefresh = 'refresh.from.upstream';
    fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        token: 'legacy.fallback.token',
        accessToken: distinctAccess,
        refreshToken: distinctRefresh,
      }),
      text: async () => '',
    })) as unknown as ReturnType<typeof vi.fn>;
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const res = await POST(makeLoginRequest() as unknown as Parameters<typeof POST>[0]);
    expect(res.status).toBe(200);

    const setCookie = res.headers.getSetCookie?.() ?? [];
    const sessionLine = setCookie.find((line) => line.startsWith(`${SESSION_COOKIE_NAME}=`));
    const refreshLine = setCookie.find((line) => line.startsWith(`${REFRESH_COOKIE_NAME}=`));
    expect(sessionLine).toBeDefined();
    expect(refreshLine).toBeDefined();
    expect(sessionLine).toContain(`=${distinctAccess}`);
    expect(refreshLine).toContain(`=${distinctRefresh}`);
    // The legacy token must NOT be used when accessToken/refreshToken are present.
    expect(sessionLine).not.toContain('legacy.fallback.token');
    expect(refreshLine).not.toContain('legacy.fallback.token');
  });

  it('echoes the upstream expiresIn in the JSON response when present', async () => {
    fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        token: 'fake.jwt.token',
        expiresIn: 900,
      }),
      text: async () => '',
    })) as unknown as ReturnType<typeof vi.fn>;
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const res = await POST(makeLoginRequest() as unknown as Parameters<typeof POST>[0]);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { expiresIn: number };
    expect(body.expiresIn).toBe(900);
  });
});

