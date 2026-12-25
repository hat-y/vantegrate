import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

vi.mock('next/headers', () => ({ cookies: vi.fn().mockResolvedValue({ get: () => ({ value: 't' }) }) }));
vi.mock('@/core/auth/jwt', () => ({ verifyToken: vi.fn().mockReturnValue({}) }));
vi.mock('@/core/lib/permissions/requireCapability', () => ({ requireCapability: vi.fn().mockResolvedValue(undefined) }));
import { GET } from '../[...path]/route';

const originalFetch = global.fetch;
const ctx = { params: Promise.resolve({ path: ['Product', 'records', 'export'] }) };
const request = () => new NextRequest('http://localhost:3000/api/objects/Product/records/export?format=xlsx&q=taladro');

describe('the export through the objects BFF', () => {
  beforeEach(() => {
    process.env.BACK_URL = 'http://bravik-back:3000';
  });
  afterEach(() => {
    vi.useRealTimers();
    global.fetch = originalFetch;
    delete process.env.BACK_URL;
  });

  it('relays the file byte for byte with its name', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(new Uint8Array([0x50, 0x4b, 0xff, 0x00, 0xfe]), {
        headers: {
          'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          'content-disposition': 'attachment; filename="productos-2026-12-25.xlsx"',
        },
      }),
    );
    global.fetch = fetchMock as unknown as typeof fetch;
    const res = await GET(request(), ctx);
    expect(fetchMock.mock.calls[0][0]).toBe('http://bravik-back:3000/api/v1/objects/Product/records/export?format=xlsx&q=taladro');
    expect(res.headers.get('content-disposition')).toBe('attachment; filename="productos-2026-12-25.xlsx"');
    expect(res.headers.get('content-type')).toContain('spreadsheetml');
    expect(Array.from(new Uint8Array(await res.arrayBuffer()))).toEqual([0x50, 0x4b, 0xff, 0x00, 0xfe]);
  });

  it('waits for a long file', async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    global.fetch = vi.fn((_u: string, init: RequestInit) => {
      signal = init.signal ?? undefined;
      return new Promise<Response>(() => {});
    }) as unknown as typeof fetch;
    void GET(request(), ctx);
    await vi.advanceTimersByTimeAsync(150_000);
    expect(signal?.aborted).toBe(false);
  });
});
