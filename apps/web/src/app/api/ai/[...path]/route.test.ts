// @vitest-environment node
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/headers', () => ({ cookies: vi.fn() }));
vi.mock('@/app/api/core/_shared', () => ({
  authorizeCoreRequest: vi.fn().mockResolvedValue({
    ok: true,
    cookieHeader: 'vantegrate_session=tok',
  }),
}));

import { NextRequest } from 'next/server';
import * as route from './route';

const ctx = (...path: string[]) => ({ params: Promise.resolve({ path }) });

let server: http.Server;
let base: string;
let seen: {
  url?: string;
  method?: string;
  body: string;
  raw: Buffer;
  headers: http.IncomingHttpHeaders;
} | null;
let release: () => void;
let upstreamClosed: Promise<void>;

beforeEach(async () => {
  seen = null;
  let gate!: () => void;
  const held = new Promise<void>((r) => (gate = r));
  release = gate;
  let closed!: () => void;
  upstreamClosed = new Promise<void>((r) => (closed = r));
  server = http.createServer((req, res) => {
    seen = { url: req.url, method: req.method, body: '', raw: Buffer.alloc(0), headers: req.headers };
    req.on('data', (chunk: Buffer) => {
      seen!.body += String(chunk);
      seen!.raw = Buffer.concat([seen!.raw, chunk]);
    });
    if (req.method === 'DELETE') {
      res.writeHead(204);
      res.end();
      return;
    }
    if (req.url?.includes('/runs')) {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'x-run-id': 'run-1' });
      res.write('id: 1\nevent: TEXT_MESSAGE_DELTA\ndata: {"message_id":"m","delta":"a"}\n\n');
      res.on('close', closed);
      void held.then(() => res.end('id: 2\nevent: RUN_FINISHED\ndata: {}\n\n'));
      return;
    }
    if (req.url?.startsWith('/api/v1/ai/attachments/')) {
      res.writeHead(200, {
        'content-type': 'image/png',
        'content-disposition': 'attachment; filename="foto.png"',
      });
      res.end('png');
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{"id":"t1"}');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  process.env.BACK_URL = base;
});

afterEach(async () => {
  delete process.env.BACK_URL;
  release();
  server.closeAllConnections();
  await new Promise<void>((r) => server.close(() => r()));
});

// "same host" uses fetch; a tenant host that differs from the backend URL uses node:http.
describe.each([
  ['backend host', '127.0.0.1'],
  ['tenant host override', 'sapsa.localhost:3000'],
])('/api/ai proxy (%s)', (_name, host) => {
  const incoming = (method: string, path: string, init: RequestInit = {}) =>
    new Request(`http://localhost:3000/api/ai/${path}`, {
      method,
      ...init,
      headers: { host: host === '127.0.0.1' ? new URL(base).host : host, ...(init.headers as object) },
    }) as never;

  it('delivers the first SSE event before the upstream run has finished', async () => {
    const res = await route.POST(
      incoming('POST', 'threads/t1/runs', { body: '{"text":"hola","context":null}' }),
      ctx('threads', 't1', 'runs'),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/event-stream');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('x-accel-buffering')).toBe('no');
    expect(res.headers.get('x-run-id')).toBe('run-1');
    const reader = res.body!.getReader();
    const first = await reader.read();
    expect(new TextDecoder().decode(first.value)).toContain('TEXT_MESSAGE_DELTA');
    release();
    let rest = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      rest += new TextDecoder().decode(value);
    }
    expect(rest).toContain('RUN_FINISHED');
  });

  it('forwards Last-Event-ID and the session cookie upstream', async () => {
    release();
    const res = await route.GET(
      incoming('GET', 'threads/t1/runs/run-1', { headers: { 'last-event-id': '5' } }),
      ctx('threads', 't1', 'runs', 'run-1'),
    );
    await res.text();
    expect(seen?.url).toBe('/api/v1/ai/threads/t1/runs/run-1');
    expect(seen?.headers['last-event-id']).toBe('5');
    expect(seen?.headers.cookie).toBe('vantegrate_session=tok');
  });

  it('aborts the upstream request when the client goes away', async () => {
    const controller = new AbortController();
    const res = await route.POST(
      incoming('POST', 'threads/t1/runs', { body: '{"text":"x"}', signal: controller.signal }),
      ctx('threads', 't1', 'runs'),
    );
    const reader = res.body!.getReader();
    await reader.read();
    controller.abort();
    await reader.cancel().catch(() => undefined);
    await expect(upstreamClosed).resolves.toBeUndefined();
  });

  it('keeps JSON routes working', async () => {
    const res = await route.POST(incoming('POST', 'threads'), ctx('threads'));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/json');
    expect(res.headers.get('x-accel-buffering')).toBeNull();
    expect(await res.json()).toEqual({ id: 't1' });
  });

  it('passes the rename and the deletes of conversations (S17) to the backend', async () => {
    const renamed = await route.PATCH(
      incoming('PATCH', 'threads/t1', { body: '{"title":"Cierre"}' }),
      ctx('threads', 't1'),
    );
    expect(renamed.status).toBe(200);
    expect(seen).toMatchObject({ method: 'PATCH', url: '/api/v1/ai/threads/t1', body: '{"title":"Cierre"}' });
    expect(seen?.headers['content-type']).toBe('application/json');
    expect(seen?.headers.cookie).toBe('vantegrate_session=tok');

    const one = await route.DELETE(incoming('DELETE', 'threads/t1'), ctx('threads', 't1'));
    expect(one.status).toBe(204);
    expect(seen).toMatchObject({ method: 'DELETE', url: '/api/v1/ai/threads/t1' });

    const all = await route.DELETE(incoming('DELETE', 'threads'), ctx('threads'));
    expect(all.status).toBe(204);
    expect(seen).toMatchObject({ method: 'DELETE', url: '/api/v1/ai/threads' });
  });

  it('writes and withdraws the 👍/👎 of one answer (S28) through PUT and DELETE only on that route', async () => {
    const body = '{"rating":"down","reason":"wrong_data","comment":"Tenía 38"}';
    const put = await route.PUT(incoming('PUT', 'messages/m1/feedback', { body }), ctx('messages', 'm1', 'feedback'));
    expect(put.status).toBe(200);
    expect(seen).toMatchObject({ method: 'PUT', url: '/api/v1/ai/messages/m1/feedback', body });
    expect(seen?.headers['content-type']).toBe('application/json');
    expect(seen?.headers.cookie).toBe('vantegrate_session=tok');

    const del = await route.DELETE(incoming('DELETE', 'messages/m1/feedback'), ctx('messages', 'm1', 'feedback'));
    expect(del.status).toBe(204);
    expect(seen).toMatchObject({ method: 'DELETE', url: '/api/v1/ai/messages/m1/feedback' });

    seen = null;
    for (const [name, call] of [
      ['PUT prefs', () => route.PUT(incoming('PUT', 'prefs', { body: '{}' }), ctx('prefs'))],
      ['PUT threads', () => route.PUT(incoming('PUT', 'threads/t1', { body: '{}' }), ctx('threads', 't1'))],
      ['PUT message', () => route.PUT(incoming('PUT', 'messages/m1', { body: '{}' }), ctx('messages', 'm1'))],
      ['PUT other', () => route.PUT(incoming('PUT', 'messages/m1/other', { body: '{}' }), ctx('messages', 'm1', 'other'))],
      ['DELETE message', () => route.DELETE(incoming('DELETE', 'messages/m1'), ctx('messages', 'm1'))],
    ] as const) {
      expect((await call()).status, name).toBe(405);
    }
    expect(seen).toBeNull();
  });

  it('forwards a file upload as the bytes it came with, boundary and length intact (S8)', async () => {
    // Bytes that are not UTF-8 (a PNG signature): a text read would corrupt them.
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xff, 0xfe, 0x00, 0x80]);
    const boundary = '----vos123';
    const body = Buffer.concat([
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="foto.png"\r\nContent-Type: image/png\r\n\r\n`,
      ),
      png,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);
    const res = await route.POST(
      incoming('POST', 'threads/t1/attachments', {
        body,
        headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
      }),
      ctx('threads', 't1', 'attachments'),
    );
    expect(res.status).toBe(200);
    expect(seen).toMatchObject({ method: 'POST', url: '/api/v1/ai/threads/t1/attachments' });
    expect(seen?.headers['content-type']).toBe(`multipart/form-data; boundary=${boundary}`);
    expect(seen?.headers.cookie).toBe('vantegrate_session=tok');
    expect(Number(seen?.headers['content-length'])).toBe(body.length);
    expect(seen?.raw.equals(body)).toBe(true);
  });

  it('forwards a voice note as the bytes it came with, to threads/:id/voice only (S8)', async () => {
    // Opus-in-WebM starts with an EBML header: not UTF-8.
    const audio = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0xff, 0xfe, 0x00, 0x80, 0x9f]);
    const boundary = '----vosvoice';
    const body = Buffer.concat([
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="audio"; filename="nota-de-voz"\r\nContent-Type: audio/webm\r\n\r\n`,
      ),
      audio,
      Buffer.from(`\r\n--${boundary}\r\nContent-Disposition: form-data; name="seconds"\r\n\r\n12\r\n--${boundary}--\r\n`),
    ]);
    const res = await route.POST(
      incoming('POST', 'threads/t1/voice', {
        body,
        headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
      }),
      ctx('threads', 't1', 'voice'),
    );
    expect(res.status).toBe(200);
    expect(seen).toMatchObject({ method: 'POST', url: '/api/v1/ai/threads/t1/voice' });
    expect(seen?.headers['content-type']).toBe(`multipart/form-data; boundary=${boundary}`);
    expect(seen?.headers.cookie).toBe('vantegrate_session=tok');
    expect(Number(seen?.headers['content-length'])).toBe(body.length);
    expect(seen?.raw.equals(body)).toBe(true);
  });

  it('reads the voice config with GET and offers no other verb for voice', async () => {
    const res = await route.GET(incoming('GET', 'voice/config'), ctx('voice', 'config'));
    expect(res.status).toBe(200);
    expect(seen).toMatchObject({ method: 'GET', url: '/api/v1/ai/voice/config' });
    for (const [name, call] of [
      ['DELETE voice', () => route.DELETE(incoming('DELETE', 'threads/t1/voice'), ctx('threads', 't1', 'voice'))],
      ['PUT voice', () => route.PUT(incoming('PUT', 'threads/t1/voice', { body: '{}' }), ctx('threads', 't1', 'voice'))],
    ] as const) {
      seen = null;
      expect((await call()).status, name).toBe(405);
      expect(seen, name).toBeNull();
    }
  });

  it('removes an unsent file with DELETE on attachments/:id only, and never the config route', async () => {
    const one = await route.DELETE(incoming('DELETE', 'attachments/a1'), ctx('attachments', 'a1'));
    expect(one.status).toBe(204);
    expect(seen).toMatchObject({ method: 'DELETE', url: '/api/v1/ai/attachments/a1' });
    seen = null;
    for (const [name, call] of [
      ['DELETE config', () => route.DELETE(incoming('DELETE', 'attachments/config'), ctx('attachments', 'config'))],
      ['DELETE attachments', () => route.DELETE(incoming('DELETE', 'attachments'), ctx('attachments'))],
      ['DELETE thread attachments', () => route.DELETE(incoming('DELETE', 'threads/t1/attachments'), ctx('threads', 't1', 'attachments'))],
      ['PUT attachment', () => route.PUT(incoming('PUT', 'attachments/a1', { body: '{}' }), ctx('attachments', 'a1'))],
    ] as const) {
      expect((await call()).status, name).toBe(405);
    }
    expect(seen).toBeNull();
  });

  it('forwards DELETE on saved/:id and refuses DELETE on saved root', async () => {
    const res = await route.DELETE(incoming('DELETE', 'saved/s1'), ctx('saved', 's1'));
    expect(res.status).toBe(204);
    expect(seen).toMatchObject({ method: 'DELETE', url: '/api/v1/ai/saved/s1' });

    seen = null;
    const root = await route.DELETE(incoming('DELETE', 'saved'), ctx('saved'));
    expect(root.status).toBe(405);
    expect(seen).toBeNull();
  });

  it('hands a downloaded file back with its type, its disposition and nosniff', async () => {
    const res = await route.GET(incoming('GET', 'attachments/a1'), ctx('attachments', 'a1'));
    expect(res.status).toBe(200);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('content-disposition')).toBe('attachment; filename="foto.png"');
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('refuses PATCH and DELETE on every other route without reaching the backend', async () => {
    const cases: [() => Promise<Response>, string][] = [
      [() => route.PATCH(incoming('PATCH', 'threads'), ctx('threads')), 'PATCH threads'],
      [() => route.PATCH(incoming('PATCH', 'threads/t1/runs'), ctx('threads', 't1', 'runs')), 'PATCH runs'],
      [() => route.PATCH(incoming('PATCH', 'prefs'), ctx('prefs')), 'PATCH prefs'],
      [() => route.DELETE(incoming('DELETE', 'threads/t1/runs/r1'), ctx('threads', 't1', 'runs', 'r1')), 'DELETE run'],
      [() => route.DELETE(incoming('DELETE', 'actions/a1/confirm'), ctx('actions', 'a1', 'confirm')), 'DELETE action'],
      [() => route.DELETE(incoming('DELETE', 'prefs'), ctx('prefs')), 'DELETE prefs'],
      [() => route.DELETE(incoming('DELETE', ''), ctx()), 'DELETE root'],
    ];
    for (const [call, name] of cases) {
      const res = await call();
      expect(res.status, name).toBe(405);
    }
    expect(seen).toBeNull();
  });
});

describe('failures never relay internal text', () => {
  const get = () =>
    route.GET(new NextRequest('http://sapsa.localhost:3000/api/ai/threads'), ctx('threads'));

  it('translates a problem answer of the backend', async () => {
    server.removeAllListeners('request');
    server.on('request', (_req, res) => {
      res.writeHead(500, { 'content-type': 'application/problem+json' });
      res.end(JSON.stringify({ title: 'Internal Server Error', detail: 'sqlx: pool timed out', traceId: 't1' }));
    });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = await get();
    expect(res.status).toBe(500);
    expect(await res.text()).not.toMatch(/sqlx|t1|Internal Server/);
  });

  it('passes on how long to wait when the backend limits requests', async () => {
    server.removeAllListeners('request');
    server.on('request', (_req, res) => {
      res.writeHead(429, { 'content-type': 'application/problem+json', 'retry-after': '42' });
      res.end(JSON.stringify({ status: 429, code: 'RATE_LIMITED', detail: 'Esperá 42 segundos.' }));
    });
    const res = await get();
    expect(res.status).toBe(429);
    expect(res.headers.get('retry-after')).toBe('42');
  });

  it('answers 502 in Spanish when the backend is unreachable', async () => {
    process.env.BACK_URL = 'http://127.0.0.1:1';
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = await get();
    expect(res.status).toBe(502);
    expect((await res.json()).detail).toBe('No se pudo contactar el servidor. Intentá de nuevo.');
  });
});
