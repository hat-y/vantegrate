// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { unstable_getResponseFromNextConfig } from 'next/experimental/testing/server';

const headersOf = async (url: string) => {
  const nextConfig = (await import('../../../../next.config')).default;
  return (await unstable_getResponseFromNextConfig({ url: `http://web:3000${url}`, nextConfig })).headers;
};

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe('security headers', () => {
  it('covers pages, API responses and files', async () => {
    for (const url of ['/', '/login', '/api/core/orders', '/api/arconte/documents/1/file', '/_next/static/a.js']) {
      const h = await headersOf(url);
      expect(h.get('x-content-type-options'), url).toBe('nosniff');
      expect(h.get('x-frame-options'), url).toBe('SAMEORIGIN');
      expect(h.get('content-security-policy'), url).toBe("frame-ancestors 'self'; base-uri 'self'");
      expect(h.get('referrer-policy'), url).toBe('strict-origin-when-cross-origin');
      expect(h.get('permissions-policy'), url).toContain('microphone=(self)');
      expect(h.get('permissions-policy'), url).toContain('camera=()');
    }
  });

  it('does not weaken what a route already sets', async () => {
    const logout = await headersOf('/api/auth/logout');
    expect(logout.get('x-frame-options')).toBe('DENY');
    expect(logout.get('content-security-policy')).toBe("frame-ancestors 'none'; base-uri 'self'");
    for (const url of ['/api/auth/password/token/abc', '/api/auth/email-change/token/abc']) {
      expect((await headersOf(url)).get('referrer-policy'), url).toBe('no-referrer');
    }
  });

  it('sends HSTS only in production, without includeSubDomains or preload', async () => {
    expect((await headersOf('/login')).get('strict-transport-security')).toBeNull();
    vi.resetModules();
    vi.stubEnv('NODE_ENV', 'production');
    expect((await headersOf('/login')).get('strict-transport-security')).toBe('max-age=31536000');
  });
});

describe('the web chat page (S32)', () => {
  it('is the only route that another site may frame', async () => {
    const chat = await headersOf('/chat-web/web_abc-1');
    expect(chat.get('x-frame-options')).toBeNull();
    // Its frame-ancestors comes from the company's sites, in the middleware.
    expect(chat.get('content-security-policy')).toBeNull();
    expect(chat.get('x-content-type-options')).toBe('nosniff');
    expect(chat.get('referrer-policy')).toBe('strict-origin-when-cross-origin');
    expect(chat.get('permissions-policy')).toContain('camera=()');
    for (const url of ['/chat-web', '/chat-web.js', '/chat-webx/a', '/sellium/chat-web/a', '/api/chat/channel']) {
      const h = await headersOf(url);
      expect(h.get('x-frame-options'), url).toBe('SAMEORIGIN');
      expect(h.get('content-security-policy'), url).toBe("frame-ancestors 'self'; base-uri 'self'");
    }
  });
});

const page = async (path: string, headers: Record<string, string> = {}) => {
  const { middleware } = await import('@/middleware');
  return middleware(
    new NextRequest(`http://web:3000${path}`, { headers: { cookie: 'vantegrate_session=s', ...headers } }),
  );
};
const policy = (res: Response) => res.headers.get('content-security-policy-report-only') ?? '';
const nonceOf = (value: string) => value.match(/'nonce-([^']+)'/)?.[1];

describe('report-only policy', () => {
  it('gives each page request its own nonce and hands it to the renderer', async () => {
    const [a, b] = [await page('/setup'), await page('/setup')];
    expect(nonceOf(policy(a))).toBeTruthy();
    expect(nonceOf(policy(a))).not.toBe(nonceOf(policy(b)));
    expect(a.headers.get('x-middleware-request-content-security-policy-report-only')).toBe(policy(a));
    expect(a.headers.get('x-middleware-request-x-vantegrate-path')).toBe('/setup');
    expect(a.headers.get('reporting-endpoints')).toBe('csp="/api/csp-report"');
    expect(a.headers.get('content-security-policy')).toBeNull();
  });

  it('ignores a policy sent by the client', async () => {
    const res = await page('/setup', { 'content-security-policy': "script-src 'nonce-abc'" });
    expect(res.headers.get('x-middleware-request-content-security-policy')).toBeNull();
    expect(res.headers.get('x-middleware-override-headers')).not.toMatch(/(^|,)content-security-policy(,|$)/);
  });

  it('is tight, with no eval in production', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    const value = policy(await page('/login', { cookie: '' }));
    const nonce = nonceOf(value);
    expect(value.split('; ')).toEqual([
      "default-src 'self'",
      `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'`,
      "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
      "font-src 'self' https://fonts.gstatic.com",
      "img-src 'self' blob: data: https:",
      "media-src 'self' blob: data:",
      "connect-src 'self'",
      "frame-src 'self' blob:",
      "object-src 'none'",
      "base-uri 'self'",
      "form-action 'self'",
      'report-uri /api/csp-report',
      'report-to csp',
    ]);
  });

  it('allows eval in development, which needs it', async () => {
    vi.stubEnv('NODE_ENV', 'development');
    expect(policy(await page('/setup'))).toContain("'strict-dynamic' 'unsafe-eval'");
  });

  it('is not added to API responses', async () => {
    expect(policy(await page('/api/core/orders'))).toBe('');
  });
});
