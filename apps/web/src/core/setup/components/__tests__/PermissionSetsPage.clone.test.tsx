// @vitest-environment jsdom
// Cloning a permission set (S26): a copy never carries a platform-only grant, because the API
// refuses (403 PLATFORM_GRANT) any create that includes one, and the copy would fail as a whole.
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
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
  key: 'vantegrate_team',
  label: 'Equipo Vantegrate',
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
  it('does not carry the platform grant into the copy', async () => {
    render(
      <ToastProvider>
        <PermissionSetsPage initialSets={[{ ...team, description: null }]} initialKey="vantegrate_team" />
      </ToastProvider>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Clonar' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Guardar' }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0].grants).toEqual(['orders:edit', 'setup:manage', 'tool.vantios:execute']);
  });
});
