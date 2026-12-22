// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryTestWrapper } from '@/core/lib/query/testUtils';
import { ToastProvider } from '@/core/components/ui/Toast';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('next/link', () => ({
  default: ({ children, href, ...p }: { children: React.ReactNode; href: string }) =>
    React.createElement('a', { href, ...p }, children),
}));

import { PermissionSetGroupsPage } from '../PermissionSetGroupsPage';

const AT = '2026-01-01T00:00:00.000Z';
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

let posts: unknown[];
let postReply: (() => Response) | null;

beforeEach(() => {
  posts = [];
  postReply = null;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/setup/navigation') {
        return json({
          apps: [{ slug: 'arconte', label: 'Arconte', sortOrder: 1, isActive: true, tabs: [] }],
        });
      }
      if (url === '/api/setup/permission-set-groups' && init?.method === 'POST') {
        posts.push(JSON.parse(String(init.body)));
        if (postReply) return postReply();
        return json(
          { id: 'g1', key: 'ventas', label: 'Ventas', componentSets: [], createdAt: AT, updatedAt: AT, defaultAppSlug: 'arconte' },
          201,
        );
      }
      return json({ message: 'unexpected' }, 500);
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderCreate() {
  render(
    <QueryTestWrapper>
      <ToastProvider>
        <PermissionSetGroupsPage initialGroups={[]} startCreate />
      </ToastProvider>
    </QueryTestWrapper>,
  );
}

async function fill() {
  fireEvent.change(screen.getByLabelText('Nombre'), { target: { value: 'Ventas' } });
  const select = (await screen.findByLabelText('Aplicación inicial')) as HTMLSelectElement;
  await screen.findByRole('option', { name: 'Arconte' });
  return select;
}

describe('PermissionSetGroupsPage create: "Aplicación inicial" (S10)', () => {
  it('sends the chosen app with the new group', async () => {
    renderCreate();
    const select = await fill();
    expect(select.value).toBe('');
    fireEvent.change(select, { target: { value: 'arconte' } });
    fireEvent.click(screen.getByRole('button', { name: 'Crear grupo' }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]).toMatchObject({ key: 'ventas', label: 'Ventas', defaultAppSlug: 'arconte' });
  });

  it('with "Ninguna" the request carries no defaultAppSlug', async () => {
    renderCreate();
    await fill();
    fireEvent.click(screen.getByRole('button', { name: 'Crear grupo' }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]).not.toHaveProperty('defaultAppSlug');
  });

  it('shows the 400 pointer error under the field', async () => {
    postReply = () =>
      json(
        {
          statusCode: 400,
          code: 'VALIDATION_ERROR',
          message: 'x',
          errors: [{ pointer: '/defaultAppSlug', detail: 'La aplicación «zzz» no existe en esta empresa' }],
        },
        400,
      );
    renderCreate();
    const select = await fill();
    fireEvent.change(select, { target: { value: 'arconte' } });
    fireEvent.click(screen.getByRole('button', { name: 'Crear grupo' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe('La aplicación «zzz» no existe en esta empresa');
  });
});
