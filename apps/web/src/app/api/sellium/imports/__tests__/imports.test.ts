import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

vi.mock('@/app/api/core/_shared', () => ({ authorizeCoreRequest: vi.fn() }));
import { authorizeCoreRequest } from '@/app/api/core/_shared';
import { GET as list, POST as upload } from '../route';
import { GET, PATCH, POST, DELETE } from '../[...path]/route';

const originalFetch = global.fetch;
const ctx = (path: string[]) => ({ params: Promise.resolve({ path }) });
const req = (url: string, init?: ConstructorParameters<typeof NextRequest>[1]) =>
  new NextRequest(`http://localhost:3000${url}`, init);
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('/api/sellium/imports', () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.BACK_URL = 'http://bravik-back:3000';
    vi.mocked(authorizeCoreRequest).mockResolvedValue({ ok: true, cookieHeader: 'vantegrate_session=t' });
    fetchMock = vi.fn().mockResolvedValue(json({ id: 'l1' }, 201));
    global.fetch = fetchMock as unknown as typeof fetch;
  });
  afterEach(() => {
    vi.useRealTimers();
    global.fetch = originalFetch;
    delete process.env.BACK_URL;
  });

  const form = (size: number) => {
    const data = new FormData();
    data.append('object', 'Product');
    data.append('file', new File([new Uint8Array(size).fill(0xff)], 'precios.xlsx'));
    return data;
  };

  it('relays a 10 MB upload byte for byte with its boundary', async () => {
    const request = req('/api/sellium/imports', { method: 'POST', body: form(10 * 1024 * 1024) });
    const type = request.headers.get('content-type') ?? '';
    const res = await upload(request);
    expect(res.status).toBe(201);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('http://bravik-back:3000/api/v1/sellium/imports');
    expect((init.headers as Record<string, string>)['Content-Type']).toBe(type);
    expect((init.body as Uint8Array).byteLength).toBeGreaterThan(10 * 1024 * 1024);
  });

  it('refuses a bigger file saying nothing was saved, without calling the API', async () => {
    const res = await upload(req('/api/sellium/imports', { method: 'POST', body: form(11 * 1024 * 1024) }));
    expect(res.status).toBe(413);
    expect((await res.json()).message).toBe(
      'El archivo pesa más de 10 MB. Partilo en varios más chicos y subilos de a uno. No se guardó nada.',
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('needs a session', async () => {
    vi.mocked(authorizeCoreRequest).mockResolvedValue({
      ok: false,
      response: new Response(null, { status: 401 }) as never,
    });
    expect((await upload(req('/api/sellium/imports', { method: 'POST', body: form(3) }))).status).toBe(401);
    expect((await GET(req('/api/sellium/imports/l1'), ctx(['l1']))).status).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('forwards the steps of a load with their query and body', async () => {
    fetchMock.mockImplementation(async () => json({}));
    await GET(req('/api/sellium/imports/l1/review?page=2&filter=problems'), ctx(['l1', 'review']));
    await PATCH(req('/api/sellium/imports/l1/rows/37', { method: 'PATCH', body: '{"leftOut":true}' }), ctx(['l1', 'rows', '37']));
    expect(fetchMock.mock.calls.map((c) => [c[0], (c[1] as RequestInit).method, (c[1] as RequestInit).body])).toEqual([
      ['http://bravik-back:3000/api/v1/sellium/imports/l1/review?page=2&filter=problems', 'GET', undefined],
      ['http://bravik-back:3000/api/v1/sellium/imports/l1/rows/37', 'PATCH', '{"leftOut":true}'],
    ]);
  });

  it('asks for the earlier loads with their query', async () => {
    fetchMock.mockResolvedValue(json({ items: [] }));
    const res = await list(req('/api/sellium/imports?object=Product'));
    expect(await res.json()).toEqual({ items: [] });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect([url, init.method]).toEqual(['http://bravik-back:3000/api/v1/sellium/imports?object=Product', 'GET']);
  });

  it('refuses dot segments and other methods', async () => {
    expect((await GET(req('/api/sellium/imports/x'), ctx(['..', 'objects']))).status).toBe(400);
    expect((await DELETE()).status).toBe(405);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(['confirm', 'undo'])('waits more than 180 seconds for %s', async (step) => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    let answer: (r: Response) => void = () => {};
    fetchMock.mockImplementation((_url: string, init: RequestInit) => {
      signal = init.signal ?? undefined;
      return new Promise<Response>((resolve) => (answer = resolve));
    });
    const pending = POST(req(`/api/sellium/imports/l1/${step}`, { method: 'POST', body: '{}' }), ctx(['l1', step]));
    await vi.advanceTimersByTimeAsync(185_000);
    expect(signal?.aborted).toBe(false);
    answer(json({ status: 'saved' }));
    expect((await pending).status).toBe(200);
  });

  it('relays the problems file byte for byte with its name', async () => {
    fetchMock.mockResolvedValue(
      new Response(new Uint8Array([0x50, 0x4b, 0xff, 0x00]), {
        headers: {
          'content-type': 'application/vnd.ms-excel',
          'content-disposition': 'attachment; filename="filas-para-corregir.xlsx"',
        },
      }),
    );
    const res = await GET(req('/api/sellium/imports/l1/problems?format=xlsx'), ctx(['l1', 'problems']));
    expect(res.headers.get('content-disposition')).toBe('attachment; filename="filas-para-corregir.xlsx"');
    expect(Array.from(new Uint8Array(await res.arrayBuffer()))).toEqual([0x50, 0x4b, 0xff, 0x00]);
  });

  it('keeps the sentence of a save that failed on the server', async () => {
    const detail = 'No se pudo guardar por un error nuestro. No se guardó nada: tu archivo y tus correcciones siguen acá. Probá de nuevo.';
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ status: 500, code: 'IMPORT_NOT_SAVED', detail }), {
        status: 500,
        headers: { 'content-type': 'application/problem+json' },
      }),
    );
    const res = await POST(req('/api/sellium/imports/l1/confirm', { method: 'POST', body: '{}' }), ctx(['l1', 'confirm']));
    expect((await res.json()).message).toBe(detail);
  });
});
