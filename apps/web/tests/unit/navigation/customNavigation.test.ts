// @vitest-environment node
// resolveCustomNavigation: server resolver over GET /api/v1/navigation (Rust, default-deny).
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { NavigationDto } from '@vantegrate/api-types';
import { startStubBackend } from '@/core/lib/backend/__tests__/stubServer';

const jar = vi.hoisted(() => ({ session: 'tok' as string | undefined }));
vi.mock('next/headers', () => ({
  cookies: vi.fn(async () => ({
    get: (name: string) =>
      name === 'vantegrate_session' && jar.session ? { value: jar.session } : undefined,
  })),
  headers: vi.fn(async () => new Headers({ host: 'acme.localhost:3000' })),
}));

import { resolveCustomNavigation } from '@/core/navigation/serverNavigation';

type Stub = Awaited<ReturnType<typeof startStubBackend>>;
let stub: Stub | undefined;

afterEach(async () => {
  delete process.env.BACK_URL;
  jar.session = 'tok';
  await stub?.close();
  stub = undefined;
});

const nav: NavigationDto = {
  apps: [
    {
      slug: 'ventas',
      label: 'Ventas',
      sortOrder: 1,
      tabs: [
        { slug: 'pedidos', label: 'Pedidos', componentKey: 'OrderPage', config: {}, sortOrder: 1, defaultOn: true },
        { slug: 'leads', label: 'Leads', objectApiName: 'Lead__c', config: {}, sortOrder: 2, defaultOn: false },
      ],
    },
  ],
};

async function serve(reply: { status?: number; body?: string }) {
  stub = await startStubBackend(reply);
  process.env.BACK_URL = stub.url;
}

describe('resolveCustomNavigation', () => {
  it('returns exactly the backend apps/tabs, calling /api/v1/navigation with Host and cookie', async () => {
    await serve({ body: JSON.stringify(nav) });
    const apps = await resolveCustomNavigation('admin');
    expect(apps.map((a) => a.NAME)).toEqual(['ventas']);
    expect(apps[0].tabs.map((t) => [t.SLUG, t.ID])).toEqual([
      ['pedidos', 'tab-ventas-pedidos'],
      ['leads', 'tab-dynamic-Lead__c'],
    ]);
    const seen = stub!.requests[0];
    expect(seen.url).toBe('/api/v1/navigation');
    expect(seen.headers.host).toBe('acme.localhost:3000');
    expect(seen.headers.cookie).toBe('vantegrate_session=tok');
  });

  it('empty grants -> nothing (no static fallback)', async () => {
    await serve({ body: JSON.stringify({ apps: [] }) });
    expect(await resolveCustomNavigation('user')).toEqual([]);
  });

  it('backend error, malformed body or unreachable backend -> a safe failure, never an empty menu', async () => {
    const safe = { userSafe: true, message: expect.not.stringMatching(/backend|127\.0|ECONN|500/) };
    await serve({ status: 500, body: '{}' });
    await expect(resolveCustomNavigation('admin')).rejects.toMatchObject(safe);
    await stub!.close();
    stub = await startStubBackend({ body: '{"apps":"x"}' });
    process.env.BACK_URL = stub.url;
    await expect(resolveCustomNavigation('admin')).rejects.toMatchObject(safe);
    await stub.close();
    await expect(resolveCustomNavigation('admin')).rejects.toMatchObject(safe);
  });

  it('a denied user has an empty menu, not a failure', async () => {
    await serve({ status: 403, body: '{}' });
    expect(await resolveCustomNavigation('admin')).toEqual([]);
  });

  it('no session -> nothing and no backend call', async () => {
    await serve({ body: JSON.stringify(nav) });
    jar.session = undefined;
    expect(await resolveCustomNavigation('admin')).toEqual([]);
    expect(stub!.requests).toHaveLength(0);
  });
});
