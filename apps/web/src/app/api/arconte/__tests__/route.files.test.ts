import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

vi.mock('next/headers', () => ({ cookies: vi.fn() }));
vi.mock('@/core/auth/jwt', () => ({ verifyToken: vi.fn() }));
vi.mock('@/app/api/core/_shared', () => ({ authorizeCoreRequest: vi.fn() }));
vi.mock('@/core/auth/requireAppAccess', () => ({ requireAppAccess: vi.fn().mockResolvedValue(undefined) }));

import { authorizeCoreRequest } from '../../core/_shared';

const originalFetch = global.fetch;

// The Arconte BFF carries what JSON cannot: the multipart upload in, and the stored original and
// the exports out, byte for byte.
describe('/api/arconte/[...path] files', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.BACK_URL = 'http://bravik-back:3000';
    (authorizeCoreRequest as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({
      ok: true,
      cookieHeader: 'vantegrate_session=valid-token',
    });
  });
  afterEach(() => {
    global.fetch = originalFetch;
    delete process.env.BACK_URL;
  });

  const ctx = (path: string[]) => ({ params: Promise.resolve({ path }) });

  it('relays a multipart upload byte for byte with its boundary, never as text', async () => {
    const upstream = JSON.stringify({ files: [{ fileName: 'a.png', accepted: true, documentId: 'd1' }] });
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(upstream, { status: 200, headers: { 'content-type': 'application/json' } }),
    );
    global.fetch = fetchMock as unknown as typeof fetch;
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xff, 0x00, 0xfe]);
    const form = new FormData();
    form.append('files', new File([png], 'a.png', { type: 'image/png' }));
    const req = new NextRequest('http://localhost:3000/api/arconte/documents/upload', { method: 'POST', body: form });
    const contentType = req.headers.get('content-type') ?? '';

    const { POST } = await import('../[...path]/route');
    const res = await POST(req as never, ctx(['documents', 'upload']));

    expect(res.status).toBe(200);
    expect((await res.json()).files[0].documentId).toBe('d1');
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('http://bravik-back:3000/api/v1/arconte/documents/upload');
    expect(init.method).toBe('POST');
    expect((init.headers as Record<string, string>)['Content-Type']).toBe(contentType);
    expect(contentType).toMatch(/^multipart\/form-data; boundary=/);
    const sent = Buffer.from(init.body as Uint8Array);
    expect(sent.includes(Buffer.from(png))).toBe(true);
    expect(sent.toString('latin1')).toContain('filename="a.png"');
  });

  it('refuses an upload above the API limit with 413 and never calls upstream', async () => {
    const fetchMock = vi.fn();
    global.fetch = fetchMock as unknown as typeof fetch;
    const req = new NextRequest('http://localhost:3000/api/arconte/documents/upload', {
      method: 'POST',
      headers: { 'content-type': 'multipart/form-data; boundary=x', 'content-length': String(8 * 4 * 1024 * 1024 + 256 * 1024 + 1) },
      body: 'x',
    });
    const { POST } = await import('../[...path]/route');
    const res = await POST(req as never, ctx(['documents', 'upload']));
    expect(res.status).toBe(413);
    expect((await res.json()).code).toBe('ARCONTE_BODY_TOO_LARGE');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('serves the stored original with its content type, bytes intact', async () => {
    const pdf = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x00, 0xff, 0x80]);
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(pdf, { status: 200, headers: { 'content-type': 'application/pdf', 'content-disposition': 'inline' } }),
    );
    global.fetch = fetchMock as unknown as typeof fetch;
    const { GET } = await import('../[...path]/route');
    const res = await GET(new NextRequest('http://localhost:3000/api/arconte/documents/d1/file'), ctx(['documents', 'd1', 'file']));

    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('application/pdf');
    expect(res.headers.get('Content-Disposition')).toBe('inline');
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(pdf);
    expect((fetchMock.mock.calls[0] as [string])[0]).toBe('http://bravik-back:3000/api/v1/arconte/documents/d1/file');
  });

  it('passes on how many documents the export carries', async () => {
    global.fetch = vi.fn().mockResolvedValue(
      new Response('a;b', { status: 200, headers: { 'content-type': 'text/csv', 'x-arconte-exported-count': '5000' } }),
    ) as unknown as typeof fetch;
    const { POST } = await import('../[...path]/route');
    const res = await POST(
      new NextRequest('http://localhost:3000/api/arconte/documents/export', { method: 'POST', body: '{}' }),
      ctx(['documents', 'export']),
    );
    expect(res.headers.get('X-Arconte-Exported-Count')).toBe('5000');
  });

  it('relays an export as a download with the file name the API chose', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response('a;b\n1;2\n', {
        status: 200,
        headers: {
          'content-type': 'text/csv; charset=utf-8',
          'content-disposition': 'attachment; filename="arconte-export-20260615-101500.csv"',
        },
      }),
    );
    global.fetch = fetchMock as unknown as typeof fetch;
    const { POST } = await import('../[...path]/route');
    const req = new NextRequest('http://localhost:3000/api/arconte/documents/export', {
      method: 'POST',
      body: JSON.stringify({ format: 'csv-semicolon', ids: ['d1'] }),
    });
    const res = await POST(req as never, ctx(['documents', 'export']));

    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('text/csv; charset=utf-8');
    expect(res.headers.get('Content-Disposition')).toBe('attachment; filename="arconte-export-20260615-101500.csv"');
    expect(await res.text()).toBe('a;b\n1;2\n');
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(init.body).toBe('{"format":"csv-semicolon","ids":["d1"]}');
  });

  it('keeps relaying API errors of the file routes as JSON, not as a download', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ title: 'Not Found', status: 404, code: 'ARCONTE_DOCUMENT_NOT_FOUND', detail: 'El documento no existe.' }), {
        status: 404,
        headers: { 'content-type': 'application/problem+json' },
      }),
    );
    global.fetch = fetchMock as unknown as typeof fetch;
    const { GET } = await import('../[...path]/route');
    const res = await GET(new NextRequest('http://localhost:3000/api/arconte/documents/d9/file'), ctx(['documents', 'd9', 'file']));
    expect(res.status).toBe(404);
    expect(res.headers.get('Content-Type')).toContain('application/json');
    const body = await res.json();
    expect(body.code).toBe('ARCONTE_DOCUMENT_NOT_FOUND');
    expect(body.message).toBe('El documento no existe.');
  });

  it('answers a sentence, not JSON, when the browser itself opens a file that fails', async () => {
    global.fetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ title: 'Not Found', status: 404, code: 'ARCONTE_DOCUMENT_NOT_FOUND', detail: 'El documento no existe.' }), {
        status: 404,
        headers: { 'content-type': 'application/problem+json' },
      }),
    ) as unknown as typeof fetch;
    const { GET } = await import('../[...path]/route');
    const res = await GET(
      new NextRequest('http://localhost:3000/api/arconte/documents/d9/file', {
        headers: { accept: 'text/html,application/xhtml+xml,*/*;q=0.8' },
      }),
      ctx(['documents', 'd9', 'file']),
    );
    expect(res.status).toBe(404);
    expect(res.headers.get('Content-Type')).toBe('text/plain; charset=utf-8');
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(await res.text()).toBe('El documento no existe.');
  });

  it('does not turn other routes into downloads: a non-JSON answer is still normalized to JSON', async () => {
    global.fetch = vi.fn().mockResolvedValue(
      new Response('<html>oops</html>', { status: 200, headers: { 'content-type': 'text/html' } }),
    ) as unknown as typeof fetch;
    const { GET } = await import('../[...path]/route');
    const res = await GET(new NextRequest('http://localhost:3000/api/arconte/documents/d1'), ctx(['documents', 'd1']));
    expect(res.headers.get('Content-Type')).toBe('application/json');
  });
});
