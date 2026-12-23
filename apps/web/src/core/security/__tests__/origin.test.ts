// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { unstable_doesMiddlewareMatch } from 'next/experimental/testing/server';
import { config, middleware } from '@/middleware';

const HOST = 'bravik.my.vantegrateos.com';
const API_DIR = path.join(__dirname, '../../../app/api');
const METHODS = ['POST', 'PUT', 'PATCH', 'DELETE'] as const;
const EXEMPT = ['/api/csp-report'];

const call = (method: string, url: string, headers: Record<string, string> = {}) =>
  middleware(
    new NextRequest(`http://web:3000${url}`, {
      method,
      headers: { host: HOST, cookie: 'vantegrate_session=s', ...headers },
    }),
  );
const passed = (res: Response) => res.headers.get('x-middleware-next') === '1';

/** Every `route.ts` under app/api that exports a mutating method, with sample URL and methods. */
function mutatingRoutes() {
  const files = (readdirSync(API_DIR, { recursive: true }) as string[]).filter((f) => /(^|\/)route\.tsx?$/.test(f));
  return files.flatMap((file) => {
    const source = readFileSync(path.join(API_DIR, file), 'utf8');
    const methods = METHODS.filter((m) =>
      new RegExp(`export\\s+(?:(?:async\\s+)?function\\s+${m}\\b|const\\s+${m}\\b|\\{[^}]*\\b${m}\\b)`).test(source),
    );
    // A dot in every dynamic segment: the asset shortcut must not let it through.
    const url = `/api/${path.dirname(file)}`.replace(/\[[^\]]+\]/g, 'a.b');
    return methods.length ? [{ url, methods }] : [];
  });
}

afterEach(() => vi.unstubAllGlobals());

describe('origin check on every change', () => {
  const routes = mutatingRoutes();

  it('finds the mutating routes', () => {
    expect(routes.length).toBeGreaterThan(50);
    expect(routes.map((r) => r.url)).toContain('/api/account/photo');
  });

  it('refuses another site on every mutating route, without calling the backend', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    for (const { url, methods } of routes) {
      expect(unstable_doesMiddlewareMatch({ config, url }), url).toBe(true);
      if (EXEMPT.includes(url)) continue;
      for (const method of methods) {
        const res = call(method, url, { 'sec-fetch-site': 'cross-site' });
        expect(res.status, `${method} ${url}`).toBe(403);
        expect(passed(res), `${method} ${url}`).toBe(false);
      }
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('answers in the shape the guarded routes use', async () => {
    const res = call('POST', '/api/core/orders', { origin: 'https://evil.example' });
    expect(res.status).toBe(403);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toEqual({
      statusCode: 403,
      error: 'Solicitud no permitida desde otro origen.',
      message: 'Solicitud no permitida desde otro origen.',
    });
  });

  it('a sibling subdomain is another origin, with or without fetch metadata', () => {
    expect(call('POST', '/api/core/orders', { 'sec-fetch-site': 'same-site' }).status).toBe(403);
    expect(call('POST', '/api/core/orders', { origin: 'https://acme.my.vantegrateos.com' }).status).toBe(403);
    expect(call('POST', '/api/core/orders', { origin: 'null' }).status).toBe(403);
  });

  it('refuses server actions and legacy paths from another site', () => {
    for (const url of ['/setup/administracion/users', '/login', '/chat/inbox', '/sellium/orders/a.b']) {
      expect(call('POST', url, { 'sec-fetch-site': 'cross-site', 'next-action': 'x' }).status, url).toBe(403);
    }
  });

  it('lets the same origin through, behind a proxy that keeps the public host', () => {
    const sameOrigin: Record<string, string>[] = [
      { 'sec-fetch-site': 'same-origin' },
      { origin: `https://${HOST}` },
      { origin: `https://${HOST}`, host: 'web:3000', 'x-forwarded-host': HOST },
      { referer: `https://${HOST}/setup` },
    ];
    for (const headers of sameOrigin) {
      expect(passed(call('POST', '/api/core/orders', headers)), JSON.stringify(headers)).toBe(true);
    }
  });

  it('lets a client with no browser headers through (servers, CLI)', () => {
    for (const method of METHODS) expect(passed(call(method, '/api/core/orders')), method).toBe(true);
  });

  it('keeps reads from another site working (links in emails)', () => {
    const headers = { 'sec-fetch-site': 'cross-site' };
    for (const url of ['/setup', '/restablecer-contrasena?token=abc', '/api/core/orders']) {
      expect(passed(call('GET', url, headers)), url).toBe(true);
    }
  });

  it('lets browser violation reports through, with no session', () => {
    const res = call('POST', '/api/csp-report', { origin: 'null', cookie: '' });
    expect(passed(res)).toBe(true);
    expect(res.headers.get('location')).toBeNull();
  });
});
