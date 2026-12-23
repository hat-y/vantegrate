import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { backendFetch } from '../backendFetch';
import { resolvePublicHost } from '../publicHost';
import { startStubBackend } from './stubServer';

describe('resolvePublicHost', () => {
  afterEach(() => {
    delete process.env.TRUST_FORWARDED_HOST;
  });

  it('uses the Host header', () => {
    expect(resolvePublicHost(new Headers({ host: 'sapsa.vantegrate.com' }))).toBe(
      'sapsa.vantegrate.com',
    );
  });

  it('ignores X-Forwarded-Host unless the proxy is trusted', () => {
    const h = new Headers({ host: 'internal:3000', 'x-forwarded-host': 'evil.example' });
    expect(resolvePublicHost(h)).toBe('internal:3000');
  });

  it('uses the first X-Forwarded-Host value when TRUST_FORWARDED_HOST=true', () => {
    process.env.TRUST_FORWARDED_HOST = 'true';
    const h = new Headers({
      host: 'internal:3000',
      'x-forwarded-host': 'sapsa.vantegrate.com, proxy.internal',
    });
    expect(resolvePublicHost(h)).toBe('sapsa.vantegrate.com');
  });

  it('falls back to Host when the trusted X-Forwarded-Host is absent', () => {
    process.env.TRUST_FORWARDED_HOST = 'true';
    expect(resolvePublicHost(new Headers({ host: 'acme.localhost:3000' }))).toBe(
      'acme.localhost:3000',
    );
  });

  it('rejects a malformed host instead of forwarding it', () => {
    expect(resolvePublicHost(new Headers({ host: 'a b\tc' }))).toBeNull();
  });

  it('returns null when there is no host at all', () => {
    expect(resolvePublicHost(new Headers())).toBeNull();
  });
});

describe('backendFetch', () => {
  let stub: Awaited<ReturnType<typeof startStubBackend>>;

  beforeEach(async () => {
    stub = await startStubBackend({ body: '{"ok":true}' });
    process.env.BACK_URL = `${stub.url}/api`;
  });

  afterEach(async () => {
    delete process.env.BACK_URL;
    delete process.env.TRUST_FORWARDED_HOST;
    await stub.close();
  });

  it.each(['sapsa.localhost:3000', null])(
    'tells the backend the address of the person, not the one of this server (host %s)',
    async (host) => {
      const incoming = new Headers({ 'x-forwarded-for': '203.0.113.7' });
      if (host) incoming.set('host', host);
      await backendFetch(incoming, '/api/v1/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      expect(stub.requests[0].headers['x-forwarded-for']).toBe('203.0.113.7');
      expect(stub.requests[0].headers['content-type']).toBe('application/json');
    },
  );

  it('invents no address when the request brings none', async () => {
    await backendFetch(new Headers({ host: 'sapsa.localhost:3000' }), '/api/auth/me');
    expect(stub.requests[0].headers['x-forwarded-for']).toBeUndefined();
  });

  it('delivers the public Host of the incoming request to the backend', async () => {
    const incoming = new Request('http://localhost:3000/api/x', {
      headers: { host: 'sapsa.localhost:3000' },
    });
    const res = await backendFetch(incoming, '/api/auth/me');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(stub.requests[0].url).toBe('/api/auth/me');
    expect(stub.requests[0].headers.host).toBe('sapsa.localhost:3000');
  });

  it('accepts a bare Headers object as the source', async () => {
    await backendFetch(new Headers({ host: 'acme.vantegrate.com' }), '/api/health');
    expect(stub.requests[0].headers.host).toBe('acme.vantegrate.com');
  });

  it('delivers the X-Forwarded-Host of a trusted proxy as Host', async () => {
    process.env.TRUST_FORWARDED_HOST = 'true';
    const headers = new Headers({
      host: 'web:3000',
      'x-forwarded-host': 'globex.vantegrate.com',
    });
    await backendFetch(headers, '/api/health');
    expect(stub.requests[0].headers.host).toBe('globex.vantegrate.com');
  });

  it('forwards method, body, headers and query string', async () => {
    await backendFetch(new Headers({ host: 'a.localhost:3000' }), '/api/views/1?x=1&y=2', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'If-Match': '"v3"', Cookie: 's=1' },
      body: '{"a":1}',
    });
    const seen = stub.requests[0];
    expect(seen.method).toBe('PUT');
    expect(seen.url).toBe('/api/views/1?x=1&y=2');
    expect(seen.body).toBe('{"a":1}');
    expect(seen.headers['if-match']).toBe('"v3"');
    expect(seen.headers.cookie).toBe('s=1');
    expect(seen.headers['content-type']).toBe('application/json');
    expect(seen.headers.host).toBe('a.localhost:3000');
  });

  it('returns status, headers and multi-valued Set-Cookie of the backend', async () => {
    await stub.close();
    stub = await startStubBackend({
      status: 412,
      headers: { ETag: '"v9"', 'Set-Cookie': 'a=1; Path=/' },
      body: '{"e":1}',
    });
    process.env.BACK_URL = stub.url;
    const res = await backendFetch(new Headers({ host: 'a.localhost:3000' }), '/api/x');
    expect(res.status).toBe(412);
    expect(res.headers.get('etag')).toBe('"v9"');
    expect(res.headers.getSetCookie()).toEqual(['a=1; Path=/']);
  });

  it('handles a 204 without a body', async () => {
    await stub.close();
    stub = await startStubBackend({ status: 204 });
    process.env.BACK_URL = stub.url;
    const res = await backendFetch(new Headers({ host: 'a.localhost:3000' }), '/api/x', {
      method: 'DELETE',
    });
    expect(res.status).toBe(204);
    expect(await res.text()).toBe('');
  });

  it('rejects with an AbortError when the signal fires', async () => {
    await stub.close();
    stub = await startStubBackend();
    process.env.BACK_URL = stub.url;
    const ctl = new AbortController();
    ctl.abort();
    await expect(
      backendFetch(new Headers({ host: 'a.localhost:3000' }), '/api/x', { signal: ctl.signal }),
    ).rejects.toMatchObject({ name: 'AbortError' });
  });
});

describe('undici fetch and the Host header (why backendFetch uses node:http)', () => {
  it('global fetch silently drops a Host override', async () => {
    const stub = await startStubBackend();
    try {
      await fetch(`${stub.url}/x`, { headers: { Host: 'sapsa.localhost:3000' } });
      expect(stub.requests[0].headers.host).not.toBe('sapsa.localhost:3000');
    } finally {
      await stub.close();
    }
  });
});
