// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryTestWrapper } from '@/core/lib/query/testUtils';
import { ToastProvider } from '@/core/components/ui/Toast';

vi.mock('next/navigation', () => ({
  usePathname: () => '/setup/administracion/users',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('@/core/auth/useLogout', () => ({ useLogout: () => vi.fn(async () => {}) }));

import { UserDetail } from '../UserDetail';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const AT = '2026-01-01T00:00:00Z';
const ana = { id: 'u1', email: 'ana@acme.test', displayName: 'Ana Pérez', isActive: true, roleKey: 'operator', createdAt: AT };

let permissions: string[];
let meEmail: string;
let loginAsReply: Response;
let posts: string[];
let location: { href: string };

beforeEach(() => {
  permissions = ['setup:manage', 'tool.login-as:execute'];
  meEmail = 'root@acme.test';
  loginAsReply = json({ success: true, expiresIn: 900 });
  posts = [];
  location = { href: '/setup' };
  vi.stubGlobal('location', location);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/auth/me') {
        return json({ user: { email: meEmail, displayName: 'Yo', permissions, mustChangePassword: false }, modules: [] });
      }
      if (url === '/api/setup/users/u1/login-as' && init?.method === 'POST') {
        posts.push(url);
        return loginAsReply;
      }
      return json({}, 404);
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderDetail(user = ana) {
  return render(
    <QueryTestWrapper>
      <ToastProvider>
        <UserDetail
          user={user}
          access={undefined}
          accessFailed={false}
          onRetryAccess={() => {}}
          onBack={() => {}}
          onChanged={() => {}}
        />
      </ToastProvider>
    </QueryTestWrapper>,
  );
}

const button = () => screen.queryByRole('button', { name: 'Ver como' });
/** The grant arrives with /me: wait until the button decision settled by waiting for an always-present control. */
async function settled() {
  await screen.findByRole('button', { name: /Editar nombre/ });
  await waitFor(() => expect((globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls.some((c) => c[0] === '/api/auth/me')).toBe(true));
  await new Promise((r) => setTimeout(r, 30));
}

describe('Setup › Usuarios › «Ver como»', () => {
  it('is offered to an administrator holding tool.login-as:execute for a non-admin active person', async () => {
    renderDetail();
    expect(await screen.findByRole('button', { name: 'Ver como' })).toBeTruthy();
  });

  it('is not offered without the grant', async () => {
    permissions = ['setup:manage'];
    renderDetail();
    await settled();
    expect(button()).toBeNull();
  });

  it('is not offered for an administrator', async () => {
    renderDetail({ ...ana, roleKey: 'admin' });
    await settled();
    expect(button()).toBeNull();
  });

  it('is not offered for an inactive person', async () => {
    renderDetail({ ...ana, isActive: false });
    await settled();
    expect(button()).toBeNull();
  });

  it('is not offered for your own account', async () => {
    meEmail = 'ana@acme.test';
    renderDetail();
    await settled();
    expect(button()).toBeNull();
  });

  it('asks first, says the actions are real and audited, and cancelling does nothing', async () => {
    renderDetail();
    fireEvent.click(await screen.findByRole('button', { name: 'Ver como' }));
    const dialog = await screen.findByRole('dialog', { name: /Ver como Ana Pérez/ });
    expect(dialog.getAttribute('aria-describedby')).toBeTruthy();
    expect(dialog.textContent).toContain('Lo que hagas queda registrado como hecho por vos en nombre de Ana Pérez');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancelar' }));
    await settled();
    expect(posts).toEqual([]);
    expect(location.href).toBe('/setup');
  });

  it('confirming opens the view and reloads the app as that person', async () => {
    renderDetail();
    fireEvent.click(await screen.findByRole('button', { name: 'Ver como' }));
    const dialog = await screen.findByRole('dialog', { name: /Ver como Ana Pérez/ });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Ver como' }));
    await waitFor(() => expect(location.href).toBe('/inicio'));
    expect(posts).toEqual(['/api/setup/users/u1/login-as']);
  });

  it('a refusal shows its message and stays on the page', async () => {
    loginAsReply = json({ code: 'CONFLICT', message: 'No se puede ver como otra persona administradora' }, 409);
    renderDetail();
    fireEvent.click(await screen.findByRole('button', { name: 'Ver como' }));
    const dialog = await screen.findByRole('dialog', { name: /Ver como Ana Pérez/ });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Ver como' }));
    expect(await screen.findByText('No se puede ver como otra persona administradora')).toBeTruthy();
    expect(location.href).toBe('/setup');
  });
});
