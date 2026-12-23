// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

let POST: (req: Request) => Promise<Response>;
let warn: ReturnType<typeof vi.spyOn>;

beforeEach(async () => {
  vi.resetModules();
  vi.useFakeTimers();
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  ({ POST } = await import('./route'));
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const send = (body: string, type = 'application/csp-report') =>
  POST(new Request('http://web/api/csp-report', { method: 'POST', headers: { 'content-type': type }, body }));
const legacy = (over: Record<string, string> = {}) =>
  JSON.stringify({
    'csp-report': {
      'document-uri': 'https://bravik.my.vantegrateos.com/restablecer-contrasena?token=SECRET#frag',
      'effective-directive': 'script-src-elem',
      'violated-directive': 'script-src-elem',
      'blocked-uri': 'https://user:pw@evil.example/x.js?key=SECRET',
      'script-sample': 'SECRET()',
      'original-policy': 'SECRET',
      ...over,
    },
  });
const lines = () => warn.mock.calls.map((c) => JSON.parse(c[0] as string));

describe('POST /api/csp-report', () => {
  it('logs only directive, blocked host and page path', async () => {
    const res = await send(legacy());
    expect(res.status).toBe(204);
    expect(lines()).toEqual([
      { event: 'csp-violation', directive: 'script-src-elem', blocked: 'evil.example', page: '/restablecer-contrasena' },
    ]);
    expect(warn.mock.calls[0][0]).not.toMatch(/SECRET|token|frag|user|pw/);
  });

  it('reads the Reporting API format', async () => {
    const body = JSON.stringify([
      { type: 'deprecation', body: {} },
      {
        type: 'csp-violation',
        body: { documentURL: 'https://h/setup?x=SECRET', effectiveDirective: 'img-src', blockedURL: 'data', sample: 'SECRET' },
      },
    ]);
    expect((await send(body, 'application/reports+json')).status).toBe(204);
    expect(lines()).toEqual([{ event: 'csp-violation', directive: 'img-src', blocked: 'data', page: '/setup' }]);
  });

  it('logs a repeated violation once', async () => {
    await send(legacy());
    await send(legacy({ 'document-uri': 'https://h/restablecer-contrasena?token=other' }));
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('caps the lines per minute and logs the rest later', async () => {
    const page = (n: number) => legacy({ 'document-uri': `https://h/p${n}` });
    for (let n = 0; n < 40; n++) await send(page(n));
    expect(warn).toHaveBeenCalledTimes(30);
    vi.advanceTimersByTime(60_001);
    await send(page(35));
    expect(warn).toHaveBeenCalledTimes(31);
  });

  it('answers 204 and logs nothing for a malformed report', async () => {
    for (const body of ['', 'not json', 'null', '[]', '[null]', '{"csp-report":5}', '{"csp-report":{}}']) {
      expect((await send(body)).status, body).toBe(204);
    }
    expect(warn).not.toHaveBeenCalled();
  });

  it('never writes what a report puts where a directive or host goes', async () => {
    await send(legacy({ 'effective-directive': 'x\n{"forged":1}', 'violated-directive': '' }));
    expect(warn).not.toHaveBeenCalled();
    await send(legacy({ 'blocked-uri': 'SECRET value' }));
    expect(lines()[0].blocked).toBe('other');
  });

  it('refuses an oversized body, declared or not', async () => {
    const huge = legacy({ 'script-sample': 'x'.repeat(20_000) });
    expect((await send(huge)).status).toBe(413);
    const stream = new ReadableStream({
      start(c) {
        c.enqueue(new TextEncoder().encode(huge));
        c.close();
      },
    });
    const res = await POST(
      new Request('http://web/api/csp-report', { method: 'POST', body: stream, duplex: 'half' } as RequestInit),
    );
    expect(res.status).toBe(413);
    expect(warn).not.toHaveBeenCalled();
  });
});
