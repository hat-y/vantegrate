import { describe, expect, it, vi, beforeEach } from 'vitest';

vi.mock('server-only', () => ({}));

vi.mock('next/headers', () => ({
  cookies: vi.fn(),
}));

import { cookies } from 'next/headers';
import {
  SESSION_COOKIE_NAME,
  REFRESH_COOKIE_NAME,
  buildSessionCookieOptions,
  buildRefreshCookieOptions,
} from '@/core/auth/session-cookie';

type SetCall = {
  name: string;
  value: string;
  options: ReturnType<typeof buildSessionCookieOptions> & { maxAge: number };
};

const setMock = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  (cookies as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({
    set: setMock,
  });
});

function capturedSetCall(index: number): SetCall {
  if (setMock.mock.calls.length <= index) {
    throw new Error(`cookies.set was not called ${index + 1} times`);
  }
  const [name, value, options] = setMock.mock.calls[index] as unknown as [
    string,
    string,
    SetCall['options'],
  ];
  return { name, value, options };
}

describe('/api/auth/logout BFF', () => {
  describe('POST (button logout from AppShell)', () => {
    it('returns 200 JSON success', async () => {
      const { POST } = await import('./route');
      const res = await POST();
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.success).toBe(true);
    });

    it('clears BOTH vantegrate_session and vantegrate_refresh cookies with maxAge=0', async () => {
      const { POST } = await import('./route');
      await POST();

      expect(setMock).toHaveBeenCalledTimes(2);

      const session = capturedSetCall(0);
      expect(session.name).toBe(SESSION_COOKIE_NAME);
      expect(session.value).toBe('');
      expect(session.options.maxAge).toBe(0);

      const refresh = capturedSetCall(1);
      expect(refresh.name).toBe(REFRESH_COOKIE_NAME);
      expect(refresh.value).toBe('');
      expect(refresh.options.maxAge).toBe(0);
    });

    it('session cookie clear matches buildSessionCookieOptions() flags', async () => {
      const { POST } = await import('./route');
      await POST();

      const session = capturedSetCall(0);
      const expected = buildSessionCookieOptions();
      expect(session.options.path).toBe(expected.path);
      expect(session.options.sameSite).toBe(expected.sameSite);
      expect(session.options.httpOnly).toBe(expected.httpOnly);
    });

    it('refresh cookie clear matches buildRefreshCookieOptions() flags', async () => {
      const { POST } = await import('./route');
      await POST();

      const refresh = capturedSetCall(1);
      const expected = buildRefreshCookieOptions();
      expect(refresh.options.path).toBe(expected.path);
      expect(refresh.options.sameSite).toBe(expected.sameSite);
      expect(refresh.options.httpOnly).toBe(expected.httpOnly);
    });
  });

  describe('GET (redirect from (app)/layout.tsx when JWT is invalid)', () => {
    function makeLogoutRequest(): Request {
      return new Request('http://localhost:3000/api/auth/logout', {
        method: 'GET',
      });
    }

    it('redirects to /login with status 307', async () => {
      const { GET } = await import('./route');
      const res = await GET(makeLogoutRequest());
      expect(res.status).toBe(307);
      expect(res.headers.get('location')).toMatch(/\/login$/);
    });

    it('clears BOTH cookies with maxAge=0 to break the redirect loop', async () => {
      const { GET } = await import('./route');
      await GET(makeLogoutRequest());

      expect(setMock).toHaveBeenCalledTimes(2);

      const session = capturedSetCall(0);
      expect(session.name).toBe(SESSION_COOKIE_NAME);
      expect(session.value).toBe('');
      expect(session.options.maxAge).toBe(0);

      const refresh = capturedSetCall(1);
      expect(refresh.name).toBe(REFRESH_COOKIE_NAME);
      expect(refresh.value).toBe('');
      expect(refresh.options.maxAge).toBe(0);
    });
  });
});


