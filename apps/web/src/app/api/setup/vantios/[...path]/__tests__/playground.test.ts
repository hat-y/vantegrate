// @vitest-environment node
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('../../../_shared', async (importActual) => ({
  ...(await importActual<typeof import('../../../_shared')>()),
  authorizeSetupAdmin: vi.fn().mockResolvedValue({
    ok: true,
    cookieHeader: 'vantegrate_session=tok',
  }),
}));

import * as route from '../route';

let server: http.Server;
let seen: { url?: string; body: string; cookie?: string } | null;
let release: () => void;

beforeEach(async () => {
  seen = null;
  let gate!: () => void;
  const held = new Promise<void>((r) => (gate = r));
  release = gate;
  server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      seen = { url: req.url, body: Buffer.concat(chunks).toString(), cookie: req.headers.cookie };
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('id: 0\nevent: PROMPT_REPORT\ndata: {"totalTokens":10}\n\n');
      void held.then(() => res.end('id: 1\nevent: RUN_FINISHED\ndata: {}\n\n'));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  process.env.BACK_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  delete process.env.BACK_URL;
  release();
  server.closeAllConnections();
  await new Promise<void>((r) => server.close(() => r()));
});

describe('POST /api/setup/vantios/playground', () => {
  it('delivers the first SSE event before the upstream run has finished', async () => {
    const req = new Request('http://localhost:3000/api/setup/vantios/playground', {
      method: 'POST',
      body: '{"text":"hola","asPermissionSet":"ventas"}',
      headers: { host: new URL(process.env.BACK_URL as string).host },
    });
    const res = await route.POST(req as never, { params: Promise.resolve({ path: ['playground'] }) });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/event-stream');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('x-accel-buffering')).toBe('no');
    const reader = res.body!.getReader();
    const first = await reader.read();
    expect(new TextDecoder().decode(first.value)).toContain('PROMPT_REPORT');
    release();
    let rest = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      rest += new TextDecoder().decode(value);
    }
    expect(rest).toContain('RUN_FINISHED');
    expect(seen?.url).toBe('/api/v1/admin/vantios/playground');
    expect(seen?.body).toBe('{"text":"hola","asPermissionSet":"ventas"}');
    expect(seen?.cookie).toBe('vantegrate_session=tok');
  });
});
