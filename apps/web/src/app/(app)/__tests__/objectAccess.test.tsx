// @vitest-environment node
//
// Object screens ask for the object, not for the app (S17, T19). Only HTTP is faked.
import React from 'react';
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { renderToStaticMarkup } from 'react-dom/server';
import jwt from 'jsonwebtoken';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startStubBackend, type StubRequest } from '@/core/lib/backend/__tests__/stubServer';

const jar = vi.hoisted(() => ({ session: '' }));
vi.mock('server-only', () => ({}));
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: () => ({ value: jar.session }) }),
  headers: async () => new Headers(),
}));
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Error(`REDIRECT:${url}`);
  },
  notFound: () => {
    throw new Error('NOT_FOUND');
  },
  useRouter: () => ({ refresh: () => {} }),
}));

import { EntityScreenBody } from '@/core/components/entity/EntityScreen';
import SelliumLayout from '../sellium/layout';

const OBJECT_SCREENS = ['categories', 'customers', 'orders', 'products'];
const child = React.createElement('div', null, 'contenido');

let stub: Awaited<ReturnType<typeof startStubBackend>>;
let grants: string[] = [];
let record: { status: number; body: unknown } = { status: 404, body: {} };

function reply(req: StubRequest) {
  const path = req.url.split('?')[0];
  if (path === '/api/v1/auth/me') {
    return { body: JSON.stringify({ user: { email: 'ana@example.test', permissions: grants } }) };
  }
  if (path.startsWith('/api/v1/objects/Customer/records/')) {
    return { status: record.status, body: JSON.stringify(record.body) };
  }
  if (path === '/api/v1/objects/Customer/schema') return { body: JSON.stringify({ fields: { items: [] } }) };
  if (path === '/api/v1/objects') return { body: JSON.stringify({ items: [], total: 0, page: 1, pageSize: 100 }) };
  return { status: 404, body: '{}' };
}

beforeEach(async () => {
  process.env.JWT_SECRET = 'test-secret';
  jar.session = jwt.sign({ sub: 'ana@example.test', role: 'user' }, 'test-secret');
  grants = [];
  record = { status: 404, body: { status: 404, code: 'RECORD_NOT_FOUND' } };
  stub = await startStubBackend(reply);
  process.env.BACK_URL = stub.url;
});
afterEach(async () => {
  delete process.env.BACK_URL;
  await stub.close();
});

const screenFor = async (recordId?: string) =>
  renderToStaticMarkup(
    (await EntityScreenBody({ objectKey: 'Customer', slug: 'customers', recordId })) as React.ReactElement,
  );
const recordCalls = () => stub.requests.filter((r) => r.url.includes('/records'));

describe('rutas de Sellium', () => {
  it('las pantallas de objeto no exigen la app', async () => {
    grants = ['customers:read'];
    expect(SelliumLayout({ children: child })).toBe(child);
  });

  it('toda otra ruta de Sellium sigue exigiéndola', async () => {
    grants = ['customers:read', 'tool.chat-console-read:execute'];
    const root = fileURLToPath(new URL('../sellium', import.meta.url));
    const others = readdirSync(root, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !OBJECT_SCREENS.includes(entry.name))
      .map((entry) => entry.name);
    expect(others).toContain('chat-console');
    for (const name of others) {
      const layout = (await import(/* @vite-ignore */ `${root}/${name}/layout.tsx`)) as {
        default: (props: { children: React.ReactNode }) => Promise<unknown>;
      };
      await expect(layout.default({ children: child })).rejects.toThrow('REDIRECT:/acceso-denegado?app=sellium');
    }
  });
});

describe('abrir un registro sin permiso', () => {
  it.each([undefined, '0198a000-0000-7000-8000-000000000001'])(
    'sin ver el objeto avisa y no pide los datos (%s)',
    async (recordId) => {
      grants = ['orders:read'];
      const html = await screenFor(recordId);
      expect(html).toContain('No tenés permiso para ver esto');
      expect(html).not.toContain('0198a000');
      expect(recordCalls()).toEqual([]);
    },
  );

  it('si el servidor responde 403 avisa en vez de romper', async () => {
    grants = ['customers:read'];
    record = { status: 403, body: { status: 403, code: 'FORBIDDEN' } };
    const html = await screenFor('0198a000-0000-7000-8000-000000000001');
    expect(html).toContain('No tenés permiso para ver esto');
  });

  it('un registro que el servidor no muestra es «no encontrado»', async () => {
    grants = ['customers:read'];
    await expect(screenFor('0198a000-0000-7000-8000-000000000001')).rejects.toThrow('NOT_FOUND');
  });

  it('si no se pueden leer los permisos no se muestra nada', async () => {
    await stub.close();
    stub = await startStubBackend({ status: 500, body: '{}' });
    process.env.BACK_URL = stub.url;
    const html = await screenFor('0198a000-0000-7000-8000-000000000001');
    expect(html).toContain('No se pudieron cargar tus permisos');
    expect(recordCalls()).toEqual([]);
  });
});
