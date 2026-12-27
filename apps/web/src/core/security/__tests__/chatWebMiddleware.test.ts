// @vitest-environment node
// S32: the chat page is framed only by the company's authorized sites, and carries no session.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const load = vi.fn();
vi.mock('@/core/modules/web-chat/loadChannel', () => ({ loadChatChannel: load }));

const channel = (sites: string[]) => ({ brand: {}, sites, open: sites.length > 0, accentColor: null });
const call = async (path: string, init: { method?: string; headers?: Record<string, string> } = {}) => {
  const { middleware } = await import('@/middleware');
  return middleware(new NextRequest(`http://acme.example.com${path}`, init));
};
const policy = (res: Response) => res.headers.get('content-security-policy') ?? '';
const directive = (res: Response, name: string) =>
  policy(res).split('; ').find((d) => d.startsWith(`${name} `));

beforeEach(() => load.mockReset());
afterEach(() => vi.unstubAllEnvs());

describe('chat page headers', () => {
  it('lets only the https addresses of the channel sites frame it, with a strict enforced policy', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    load.mockResolvedValue(channel(['tienda.com.ar', 'www.tienda.com.ar']));
    const res = await call('/chat-web/web_abc');
    expect(res.status).toBe(200);
    expect(directive(res, 'frame-ancestors')).toBe(
      'frame-ancestors https://tienda.com.ar https://www.tienda.com.ar',
    );
    expect(load.mock.calls[0][1]).toBe('web_abc');
    const nonce = policy(res).match(/'nonce-([^']+)'/)?.[1];
    expect(directive(res, 'script-src')).toBe(`script-src 'self' 'nonce-${nonce}' 'strict-dynamic'`);
    expect(directive(res, 'default-src')).toBe("default-src 'none'");
    expect(directive(res, 'connect-src')).toBe("connect-src 'self'");
    expect(directive(res, 'img-src')).toBe("img-src 'self'");
    expect(res.headers.get('x-middleware-request-content-security-policy')).toBe(policy(res));
  });

  it('hands the page the one channel it read, and drops one the visitor sends', async () => {
    const header = 'x-vantegrate-chat-channel';
    load.mockResolvedValue(channel(['tienda.com']));
    const res = await call('/chat-web/web_abc', { headers: { [header]: 'forged' } });
    const handed = res.headers.get(`x-middleware-request-${header}`) ?? '';
    expect(JSON.parse(decodeURIComponent(handed))).toEqual(channel(['tienda.com']));
    expect(load).toHaveBeenCalledTimes(1);
    load.mockResolvedValue(null);
    for (const path of ['/chat-web/web_abc', '/inicio']) {
      const other = await call(path, { headers: { [header]: 'forged', cookie: 'vantegrate_session=s' } });
      expect(other.headers.get(`x-middleware-request-${header}`), path).toBeNull();
      expect(other.headers.get('x-middleware-override-headers')?.split(','), path).not.toContain(header);
    }
  });

  it('adds plain http and any port only in development', async () => {
    vi.stubEnv('NODE_ENV', 'development');
    load.mockResolvedValue(channel(['tienda.localhost']));
    expect(directive(await call('/chat-web/web_abc'), 'frame-ancestors')).toBe(
      'frame-ancestors https://tienda.localhost:* http://tienda.localhost:*',
    );
  });

  it('cannot be framed when the key opens nothing, the chat has no site or the path is not a key', async () => {
    for (const answer of [null, channel([])]) {
      load.mockResolvedValue(answer);
      expect(directive(await call('/chat-web/web_abc'), 'frame-ancestors')).toBe("frame-ancestors 'none'");
    }
    load.mockClear();
    load.mockResolvedValue(channel(['tienda.com']));
    for (const path of ['/chat-web/a.b', '/chat-web/web_abc/more', '/CHAT-WEB/web_abc', '/chat-web/a%20b']) {
      expect(directive(await call(path), 'frame-ancestors'), path).toBe("frame-ancestors 'none'");
    }
    expect(load).not.toHaveBeenCalled();
  });

  it('never redirects a visitor who brings session cookies, and sets none', async () => {
    load.mockResolvedValue(channel(['tienda.com']));
    for (const cookie of ['', 'vantegrate_refresh=r', 'vantegrate_session=s; vantegrate_pwchange=1']) {
      const res = await call('/chat-web/web_abc', { headers: { cookie } });
      expect(res.status, cookie).toBe(200);
      expect(res.headers.get('location')).toBeNull();
      expect(res.headers.get('set-cookie')).toBeNull();
    }
  });

  it('lets the public chat API through in development only', async () => {
    vi.stubEnv('NODE_ENV', 'development');
    for (const path of ['/api/chat/channel', '/api/chat/send', '/api/chat/messages']) {
      expect((await call(path)).headers.get('location'), path).toBeNull();
    }
    expect((await call('/api/chat/conversations')).headers.get('location')).toContain('/login');
    vi.stubEnv('NODE_ENV', 'production');
    expect((await call('/api/chat/send')).headers.get('location')).toContain('/login');
  });
});
