// @vitest-environment node
// A screen out of the menu (`defaultOn: false`) still opens by its URL. Only HTTP is faked.
import jwt from 'jsonwebtoken';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startStubBackend } from '@/core/lib/backend/__tests__/stubServer';
import TabPlaceholder from '@/core/components/ui/TabPlaceholder';

const jar = vi.hoisted(() => ({ session: '' }));
vi.mock('server-only', () => ({}));
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: () => ({ value: jar.session }) }),
  headers: async () => new Headers(),
}));

import DynamicPage from '../[appName]/[tabKey]/page';

let stub: Awaited<ReturnType<typeof startStubBackend>>;

beforeEach(async () => {
  process.env.JWT_SECRET = 'test-secret';
  jar.session = jwt.sign({ sub: 'ana@example.test', role: 'user' }, 'test-secret');
  stub = await startStubBackend((req) => ({
    body: req.url.startsWith('/api/v1/auth/me')
      ? JSON.stringify({ user: { permissions: ['app.sellium:visible'] } })
      : JSON.stringify({
          apps: [
            {
              slug: 'sellium',
              label: 'Sellium',
              sortOrder: 1,
              tabs: [{ slug: 'panel', label: 'Panel', componentKey: 'SelliumPanelPage', sortOrder: 1, defaultOn: false }],
            },
          ],
        }),
  }));
  process.env.BACK_URL = stub.url;
});
afterEach(async () => {
  delete process.env.BACK_URL;
  await stub.close();
});

describe('pantalla fuera del menú', () => {
  it('abre por URL', async () => {
    const page = await DynamicPage({ params: Promise.resolve({ appName: 'sellium', tabKey: 'panel' }) });
    expect(page.type).not.toBe(TabPlaceholder);
  });
});
