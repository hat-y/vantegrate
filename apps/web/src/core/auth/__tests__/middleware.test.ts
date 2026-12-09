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

  it('logged-in users on /login go to the dashboard', () => {
    expect(location(go('/login', 'vantegrate_session=s'))).toBe('/dashboard');
  });
});
