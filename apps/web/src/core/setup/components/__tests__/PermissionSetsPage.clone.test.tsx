// @vitest-environment jsdom
// Cloning a permission set (S26): `tool.vantios-models:execute` is a normal grant, so the copy
// carries every grant of the source, that one included.
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { renderWithQuery as render } from '@/core/lib/query/testUtils';
import type { PermissionSet } from '@vantegrate/api-types';
import { ToastProvider } from '@/core/components/ui/Toast';

// Stable references: the page re-runs effects when the router or the params object changes.
const nav = vi.hoisted(() => ({
  router: { push: () => {}, replace: () => {} },
  params: new URLSearchParams(),
}));
vi.mock('next/navigation', () => ({
  useRouter: () => nav.router,
  useSearchParams: () => nav.params,
}));
vi.mock('next/link', () => ({
  default: ({ children, href, ...p }: { children: React.ReactNode; href: string }) =>
    React.createElement('a', { href, ...p }, children),
}));
// The detail view is covered by its own tests; here it is only the button that starts the copy.
vi.mock('../PermissionSetDetail', async (importActual) => ({
  ...(await importActual<typeof import('../PermissionSetDetail')>()),
  PermissionSetDetail: ({ onClone }: { onClone: () => void }) => (
    <button type="button" onClick={onClone}>
      Clonar
    </button>
  ),
}));

import { PermissionSetsPage } from '../PermissionSetsPage';

const AT = '2026-01-01T00:00:00.000Z';
const MODELS = 'tool.vantios-models:execute';
const team: PermissionSet = {
  id: '0190d8a0-7c1e-7a55-9f5b-3d6f4f1c2a12',
  key: 'administrators',
  label: 'Administradores',
  grants: ['orders:edit', 'setup:manage', MODELS, 'tool.vantios:execute'],
  createdAt: AT,
  updatedAt: AT,
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

let posts: { grants: string[]; key: string }[];

beforeEach(() => {
  posts = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/setup/permission-sets' && init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as { grants: string[]; key: string };
        posts.push(body);
        return json({ ...team, ...body, id: 'new', label: 'Copia' }, 201);
      }
      return json({ message: `unexpected ${url}` }, 500);
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('cloning a permission set', () => {
  it('carries every grant of the source into the copy, the models grant included', async () => {
    render(
      <ToastProvider>
        <PermissionSetsPage initialSets={[{ ...team, description: null }]} initialKey="administrators" />
      </ToastProvider>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Clonar' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Clonar' }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0].grants).toEqual(['orders:edit', 'setup:manage', MODELS, 'tool.vantios:execute']);
  });
});
