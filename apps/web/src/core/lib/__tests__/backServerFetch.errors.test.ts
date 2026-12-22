import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/headers', () => ({
  cookies: vi.fn(async () => ({ get: () => ({ value: 'secret-session' }) })),
}));

import { cookies } from 'next/headers';
import { backServerFetch } from '@/core/lib/backServerFetch';
import { BackendError } from '@/core/lib/errors/userError';

describe('backServerFetch errors', () => {
  const realFetch = globalThis.fetch;
  let log: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    process.env.BACK_URL = 'http://localhost:3002';
    log = vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    globalThis.fetch = realFetch;
    log.mockRestore();
  });

  it('throws a BackendError whose message is safe', async () => {
    const body = { code: 'ORDER_EMPTY', detail: 'The order has no items', traceId: 't' };
    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify(body), { status: 422 }),
    ) as unknown as typeof fetch;

    const err = await backServerFetch('/orders').catch((e: unknown) => e);

    expect(err).toBeInstanceOf(BackendError);
    expect(err).toMatchObject({
      status: 422,
      code: 'ORDER_EMPTY',
      message: 'El pedido no tiene productos.',
      body,
    });
  });

  it('turns an unreachable backend into a 502 without host or port, and logs the cause', async () => {
    globalThis.fetch = vi
      .fn()
      .mockRejectedValue(new TypeError('connect ECONNREFUSED 127.0.0.1:3002')) as unknown as typeof fetch;

    const err = (await backServerFetch('/orders?q=ana').catch((e: unknown) => e)) as BackendError;

    expect(err).toBeInstanceOf(BackendError);
    expect(err.status).toBe(502);
    expect(err.message).toBe('No se pudo contactar el servidor. Intentá de nuevo.');
    const logged = JSON.stringify(log.mock.calls);
    expect(logged).toContain('ECONNREFUSED');
    expect(logged).not.toMatch(/secret-session|q=ana/);
  });

  it('lets Next control-flow errors through', async () => {
    const dynamic = Object.assign(new Error('Dynamic server usage'), {
      digest: 'DYNAMIC_SERVER_USAGE',
    });
    vi.mocked(cookies).mockRejectedValueOnce(dynamic);
    await expect(backServerFetch('/orders')).rejects.toBe(dynamic);
    globalThis.fetch = vi.fn().mockRejectedValue(dynamic) as unknown as typeof fetch;
    await expect(backServerFetch('/orders')).rejects.toBe(dynamic);
  });
});
