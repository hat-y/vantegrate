// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { startStubBackend } from '@/core/lib/backend/__tests__/stubServer';
import { resolveCustomNavigation } from '../serverNavigation';

vi.mock('server-only', () => ({}));
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => ({ value: 'tok' }) }) }));

let stub: Awaited<ReturnType<typeof startStubBackend>>;
async function start(status: number, body: string) {
  stub = await startStubBackend({ status, body });
  process.env.BACK_URL = stub.url;
}
afterEach(async () => {
  delete process.env.BACK_URL;
  await stub?.close();
});

describe('resolveCustomNavigation', () => {
  it('returns no apps when the backend says there are none or denies them', async () => {
    await start(200, JSON.stringify({ apps: [] }));
    expect(await resolveCustomNavigation('user')).toEqual([]);
    await stub.close();
    await start(403, '{}');
    expect(await resolveCustomNavigation('user')).toEqual([]);
  });

  it.each([
    [500, '{"detail":"db error"}'],
    [200, '{"nope":true}'],
    [200, 'not json'],
  ])('fails, in safe words, on %s %s', async (status, body) => {
    await start(status, body);
    await expect(resolveCustomNavigation('user')).rejects.toMatchObject({
      userSafe: true,
      message: expect.not.stringContaining('db error'),
    });
  });
});
