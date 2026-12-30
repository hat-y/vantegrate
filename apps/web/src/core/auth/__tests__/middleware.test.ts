// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { NextRequest } from 'next/server';
import { middleware } from '@/middleware';

const go = (path: string, cookie?: string) =>
  middleware(
    new NextRequest(`http://localhost:3000${path}`, cookie ? { headers: { cookie } } : undefined),
  );
const location = (res: Response) => {
  const u = new URL(res.headers.get('location')!);
  return u.pathname + u.search;
};

describe('middleware session handling', () => {
  it('no cookies on a private page -> /login', () => {
    expect(location(go('/dashboard'))).toBe('/login');
  });

  it('redirects stay on the browser host, not the container hostname', () => {
    const headers = {
      host: 'bravik.my.vantegrateos.com',
      'x-forwarded-proto': 'https',
      cookie: 'vantegrate_refresh=r',
    };
    const refresh = middleware(
      new NextRequest('https://144c40920ded:3000/sellium/chat-console', { headers }),
    );
    expect(refresh.headers.get('location')).toBe(
      `https://bravik.my.vantegrateos.com/api/auth/refresh?next=${encodeURIComponent('/sellium/chat-console')}`,
    );
    const login = middleware(
      new NextRequest('https://144c40920ded:3000/inicio', {
        headers: { host: 'bravik.my.vantegrateos.com', 'x-forwarded-proto': 'https' },
      }),
    );
    expect(login.headers.get('location')).toBe('https://bravik.my.vantegrateos.com/login');
  });

  it('only the refresh cookie left -> refresh round trip carrying the path', () => {
    const res = go('/setup/users?tab=2', 'vantegrate_refresh=r');
    expect(res.status).toBe(307);
    expect(location(res)).toBe(`/api/auth/refresh?next=${encodeURIComponent('/setup/users?tab=2')}`);
  });

  it('the refresh round trip does not loop on API routes or /login', () => {
    expect(go('/api/core/orders', 'vantegrate_refresh=r').headers.get('location')).toBeNull();
    expect(go('/api/auth/refresh', 'vantegrate_refresh=r').headers.get('location')).toBeNull();
    expect(go('/login', 'vantegrate_refresh=r').headers.get('location')).toBeNull();
  });

  it('with a session cookie, pages pass through and expose the requested path to server components', () => {
    const res = go('/setup/users?tab=2', 'vantegrate_session=s');
    expect(res.headers.get('location')).toBeNull();
    expect(res.headers.get('x-middleware-request-x-vantegrate-path')).toBe('/setup/users?tab=2');
  });

  it('logged-in users on /login go to the landing route', () => {
    expect(location(go('/login', 'vantegrate_session=s'))).toBe('/inicio');
  });

  it('the root path goes to the landing route (the app is decided there, never hard-coded)', () => {
    expect(location(go('/', 'vantegrate_session=s'))).toBe('/inicio');
  });

  describe('temporary password hint (S29): the redirect happens before any render', () => {
    const hinted = 'vantegrate_session=s; vantegrate_pwchange=1';

    it('sends every page to the change page with a plain redirect', () => {
      for (const path of ['/dashboard', '/', '/login', '/setup/users?tab=2', '/sellium/orders']) {
        const res = go(path, hinted);
        expect(res.status, path).toBe(307);
        expect(location(res), path).toBe('/account/password');
      }
    });

    it('lets the change page, logout and every API route through', () => {
      for (const path of ['/account/password', '/api/auth/logout', '/api/auth/password', '/api/core/orders']) {
        expect(go(path, hinted).headers.get('location'), path).toBeNull();
      }
    });

    it('does nothing without the hint or without a session', () => {
      expect(go('/dashboard', 'vantegrate_session=s').headers.get('location')).toBeNull();
      expect(location(go('/dashboard', 'vantegrate_pwchange=1'))).toBe('/login');
    });
  });
  describe('password-link pages (user-onboarding S1, S2)', () => {
    const pages = ['/olvide-contrasena', '/restablecer-contrasena?token=abc', '/confirmar-email?token=abc'];

    it('are reachable with no session at all', () => {
      for (const path of pages) {
        const res = go(path);
        expect(res.headers.get('location'), path).toBeNull();
        expect(res.status, path).toBe(200);
      }
    });

    it('a stale refresh cookie does not bounce them through /api/auth/refresh', () => {
      for (const path of pages) {
        expect(go(path, 'vantegrate_refresh=r').headers.get('location'), path).toBeNull();
      }
    });

    it('stay reachable for a user still holding a temporary password', () => {
      for (const path of pages) {
        expect(go(path, 'vantegrate_session=s; vantegrate_pwchange=1').headers.get('location'), path).toBeNull();
      }
    });

    it('their public BFF routes pass without a session too', () => {
      for (const path of ['/api/auth/password/forgot', '/api/auth/password/token/abc', '/api/auth/password/reset']) {
        expect(go(path).headers.get('location'), path).toBeNull();
      }
    });

    it('private pages still need a session', () => {
      expect(location(go('/setup/administracion/users'))).toBe('/login');
    });
  });
});

describe('/api/version', () => {
  it('answers a tab whose session expired, and only that exact path', () => {
    const ask = (path: string) => middleware(new NextRequest(`http://web:3000${path}`, { headers: { host: 'acme.localhost' } }));
    expect(ask('/api/version').headers.get('x-middleware-next')).toBe('1');
    expect(ask('/api/versions').headers.get('location')).toContain('/login');
  });
});
