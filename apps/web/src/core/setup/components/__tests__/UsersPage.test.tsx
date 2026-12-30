// @vitest-environment jsdom
import React from 'react';
import type { PersonDetailsPatch } from '@vantegrate/api-types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryTestWrapper } from '@/core/lib/query/testUtils';
import { ToastProvider } from '@/core/components/ui/Toast';

/** The URL is the state of the page (`?usuario=<id>`): a tiny store the router mock writes and the hook reads. */
const nav = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  let params = new URLSearchParams();
  return {
    set(next: string) {
      params = new URLSearchParams(next);
      listeners.forEach((l) => l());
    },
    subscribe(l: () => void) {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    get: () => params,
    pushes: [] as string[],
  };
});
vi.mock('next/navigation', async () => {
  const React = await import('react');
  return {
    usePathname: () => '/setup/administracion/users',
    useRouter: () => ({
      push: (href: string) => {
        nav.pushes.push(href);
        nav.set(href.includes('?') ? href.split('?')[1] : '');
      },
      replace: (href: string) => nav.set(href.includes('?') ? href.split('?')[1] : ''),
      back: () => nav.set(''),
    }),
    useSearchParams: () => React.useSyncExternalStore(nav.subscribe, nav.get, nav.get),
  };
});

const logout = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('@/core/auth/useLogout', () => ({ useLogout: () => logout }));

import { gridLines } from './groupDetailScreen';
import { whenWords } from '@/core/account/when';
import { UsersPage } from '../UsersPage';
import { userPageHref } from '../ui/PersonLink';

type Assignment = { userId: string; email: string; displayName: string; grantedAt: string; expirationDate?: string };
type Fake = {
  users: { id: string; email: string; displayName: string; isActive: boolean; createdAt: string; lastLoginAt?: string | null }[];
  setAssignments: Record<string, Assignment[]>;
  groupAssignments: Record<string, Assignment[]>;
  invites: unknown[];
  links: string[];
  calls: { method: string; url: string; body: unknown }[];
  renames: ({ id: string } & PersonDetailsPatch)[];
  renameReply: null | { status: number; body: unknown };
  inviteReply: null | { status: number; body: unknown };
  linkReply: null | { status: number; body: unknown };
  mutateReply: null | { status: number; body: unknown };
  /** Email of the signed-in administrator (`/api/auth/me`). */
  meEmail: string;
  /** Replies for the admin actions, keyed by `deactivate` | `reactivate` | `sessions` | `email`. */
  adminReply: Record<string, { status: number; body: unknown }>;
  /** Invitation state per user id (`GET /api/setup/users/{id}/invitation`); default `accepted`. */
  invitation: Record<string, 'pending' | 'sent' | 'accepted'>;
  admin: { method: string; url: string; body: unknown }[];
};
let fake: Fake;
const VENTAS_GRANTS = ['orders:read', 'orders:delete', 'arconte_documents:read'];

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const problem = (status: number, code: string, message: string) => json({ code, message }, status);
const AT = '2026-01-01T00:00:00Z';
const assignment = (userId: string, email: string, name: string, expirationDate?: string): Assignment => ({
  userId,
  email,
  displayName: name,
  grantedAt: AT,
  ...(expirationDate ? { expirationDate } : {}),
});

beforeEach(() => {
  nav.set('');
  nav.pushes.length = 0;
  fake = {
    users: [
      { id: 'u1', email: 'ana@acme.test', displayName: 'Ana', isActive: true, createdAt: AT },
      { id: 'u2', email: 'baja@acme.test', displayName: 'Baja', isActive: false, createdAt: AT },
    ],
    setAssignments: {
      ventas: [assignment('u1', 'ana@acme.test', 'Ana', '2030-05-10T23:59:59Z')],
      soporte: [],
    },
    groupAssignments: { equipo: [assignment('u1', 'ana@acme.test', 'Ana')], externos: [] },
    invites: [],
    links: [],
    calls: [],
    renames: [],
    renameReply: null,
    inviteReply: null,
    linkReply: null,
    mutateReply: null,
    meEmail: 'root@acme.test',
    adminReply: {},
    invitation: {},
    admin: [],
  };
  logout.mockClear();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      if (url === '/api/setup/permission-sets') {
        return json([
          { key: 'ventas', label: 'Ventas', description: 'Pedidos y documentos', grants: VENTAS_GRANTS },
          { key: 'soporte', label: 'Soporte', grants: ['customers:read'] },
          { key: 'catalogo', label: 'Catálogo', grants: ['products:read', 'products:delete'] },
        ]);
      }
      if (url === '/api/setup/object-catalog') {
        return json({
          objects: [
            { resource: 'orders', label: 'Pedido', apiName: 'Order', isSystem: true },
            { resource: 'customers', label: 'Cliente', apiName: 'Customer', isSystem: true },
            { resource: 'products', label: 'Producto', apiName: 'Product', isSystem: true },
          ],
          fields: [],
        });
      }
      if (url === '/api/setup/tab-catalog') {
        return json({
          tabs: [
            { appName: 'arconte', appLabel: 'Arconte', tabSlug: 'facturas', tabLabel: 'Facturas', tabId: 't1', permApp: 'arconte', permTab: 'facturas' },
          ],
        });
      }
      if (url === '/api/setup/vantios/actions') return json([]);
      if (url === '/api/setup/muting-permission-sets/equipo-muting') {
        return json({ key: 'equipo-muting', label: 'Sin borrar productos', description: null, mutes: ['products:delete'] });
      }
      if (url === '/api/setup/permission-set-groups') {
        return json({
          groups: [
            {
              id: 'g1',
              key: 'equipo',
              label: 'Equipo comercial',
              componentSets: [{ id: 's3', key: 'catalogo', label: 'Catálogo' }],
              mutingSetKey: 'equipo-muting',
              createdAt: AT,
              updatedAt: AT,
            },
            { id: 'g2', key: 'externos', label: 'Externos', componentSets: [], createdAt: AT, updatedAt: AT },
          ],
        });
      }
      const listed = /^\/api\/setup\/(permission-sets|permission-set-groups)\/([^/]+)\/assignments$/.exec(url);
      if (listed) {
        const table = listed[1] === 'permission-sets' ? fake.setAssignments : fake.groupAssignments;
        return json({ assignments: table[listed[2]] ?? [] });
      }
      const mut = /^\/api\/setup\/users\/([^/]+)\/(permission-sets|permission-set-groups)\/([^/]+)$/.exec(url);
      if (mut) {
        const body = init?.body ? JSON.parse(String(init.body)) : undefined;
        fake.calls.push({ method, url, body });
        if (fake.mutateReply) return json(fake.mutateReply.body, fake.mutateReply.status);
        const user = fake.users.find((u) => u.id === mut[1])!;
        const table = mut[2] === 'permission-sets' ? fake.setAssignments : fake.groupAssignments;
        const rows = (table[mut[3]] ??= []);
        if (method === 'POST') rows.push(assignment(user.id, user.email, user.displayName, body?.expirationDate));
        if (method === 'DELETE') table[mut[3]] = rows.filter((r) => r.userId !== user.id);
        if (method === 'PATCH') {
          const row = rows.find((r) => r.userId === user.id);
          if (row) row.expirationDate = body.expirationDate ?? undefined;
        }
        return new Response(null, { status: 204 });
      }
      if (url === '/api/setup/users' && method === 'POST') {
        const body = JSON.parse(String(init!.body)) as { email: string; name: string; sendInvitation?: boolean };
        fake.invites.push(body);
        if (fake.inviteReply) return json(fake.inviteReply.body, fake.inviteReply.status);
        fake.users.push({ id: 'u3', email: body.email, displayName: body.name, isActive: true, createdAt: AT });
        if (body.sendInvitation === false) {
          fake.invitation.u3 = 'pending';
          return json({ id: 'u3', email: body.email, displayName: body.name, permissionSetKeys: [], invitationSent: false }, 201);
        }
        return json({ id: 'u3', email: body.email, displayName: body.name, permissionSetKeys: [], expiresAt: 'x' }, 201);
      }
      if (url === '/api/setup/users') return json({ users: fake.users });
      const rename = /^\/api\/setup\/users\/([^/]+)\/details$/.exec(url);
      if (rename && method === 'PATCH') {
        const details = JSON.parse(String(init!.body)) as PersonDetailsPatch;
        fake.renames.push({ id: rename[1], ...details });
        if (fake.renameReply) return json(fake.renameReply.body, fake.renameReply.status);
        const target = fake.users.find((u) => u.id === rename[1]);
        if (target) Object.assign(target, details);
        return json({ displayName: target?.displayName ?? '', ...details });
      }
      if (url === '/api/auth/me') {
        return json({ user: { email: fake.meEmail, displayName: 'Yo', permissions: ['setup:manage'], mustChangePassword: false }, modules: [] });
      }
      const act = /^\/api\/setup\/users\/([^/]+)\/(deactivate|reactivate|sessions\/revoke|email)$/.exec(url);
      if (act && method === 'POST') {
        const kind = act[2] === 'sessions/revoke' ? 'sessions' : act[2];
        const body = init?.body ? JSON.parse(String(init.body)) : undefined;
        fake.admin.push({ method, url, body });
        const reply = fake.adminReply[kind];
        if (reply) return json(reply.body, reply.status);
        const target = fake.users.find((u) => u.id === act[1])!;
        if (kind === 'deactivate') target.isActive = false;
        if (kind === 'reactivate') target.isActive = true;
        if (kind === 'sessions') return json({ revoked: 2 });
        if (kind === 'email') return json({ newEmail: body.email, expiresAt: '2026-12-16T00:00:00Z' }, 202);
        return json({ id: target.id, isActive: target.isActive, changed: true });
      }
      const inv = /^\/api\/setup\/users\/([^/]+)\/invitation$/.exec(url);
      if (inv && method === 'GET') return json({ state: fake.invitation[inv[1]] ?? 'accepted' });
      const link = /^\/api\/setup\/users\/([^/]+)\/password-link$/.exec(url);
      if (link && method === 'POST') {
        fake.links.push(link[1]);
        if (fake.linkReply) return json(fake.linkReply.body, fake.linkReply.status);
        if (fake.invitation[link[1]] && fake.invitation[link[1]] !== 'accepted') {
          fake.invitation[link[1]] = 'sent';
          return json({ purpose: 'invite', expiresAt: 'x' }, 202);
        }
        return json({ purpose: 'reset', expiresAt: 'x' }, 202);
      }
      throw new Error(`unexpected fetch ${method} ${url}`);
    }),
  );
});
afterEach(() => {
  cleanup();
  // The lists keep their filters in the address bar, which jsdom shares between tests.
  window.history.replaceState(null, '', '/');
  vi.unstubAllGlobals();
});

function renderPage() {
  return render(
    <QueryTestWrapper>
      <ToastProvider>
        <UsersPage />
      </ToastProvider>
    </QueryTestWrapper>,
  );
}

async function openForm() {
  renderPage();
  await screen.findByText('ana@acme.test');
  fireEvent.click(screen.getByRole('button', { name: 'Nuevo usuario' }));
  return await screen.findByRole('dialog', { name: 'Nuevo usuario' });
}

function fillForm(dialog: HTMLElement, name: string, email: string) {
  fireEvent.change(within(dialog).getByLabelText('Nombre y apellido'), { target: { value: name } });
  fireEvent.change(within(dialog).getByLabelText('Correo'), { target: { value: email } });
}

async function openDetail(id: string, heading: string) {
  nav.set(`usuario=${id}`);
  renderPage();
  await screen.findByRole('heading', { level: 1, name: heading });
  await screen.findByRole('heading', { level: 2, name: 'Permisos asignados' });
}

const ficha = () => screen.getByRole('region', { name: 'Ficha de la persona' });

const confirmDialog = (name: string) => screen.findByRole('dialog', { name });

describe('Setup › Usuarios: lista', () => {
  it('says when each person last signed in, and «Nunca entró» without a sign-in', async () => {
    const at = new Date(Date.now() - 3 * 86_400_000).toISOString();
    fake.users[0]!.lastLoginAt = at;
    fake.users[1]!.lastLoginAt = null;
    renderPage();
    await screen.findByText('ana@acme.test');
    const table = screen.getByRole('table');
    expect(within(within(table).getByText('ana@acme.test').closest('tr')!).getByText(whenWords(at))).toBeTruthy();
    expect(within(within(table).getByText('baja@acme.test').closest('tr')!).getByText('Nunca entró')).toBeTruthy();
  });

  it('sorts by last sign-in, never first', async () => {
    fake.users[0]!.lastLoginAt = new Date(Date.now() - 86_400_000).toISOString();
    fake.users[1]!.lastLoginAt = null;
    renderPage();
    await screen.findByText('ana@acme.test');
    const names = () => screen.getAllByRole('button', { name: /^Abrir a / }).map((b) => b.textContent);
    const header = within(screen.getByRole('table')).getByRole('button', { name: /Último ingreso/ });
    fireEvent.click(header);
    expect(names()).toEqual(['Baja', 'Ana']);
    fireEvent.click(header);
    expect(names()).toEqual(['Ana', 'Baja']);
  });

  it('says it on the person’s page too', async () => {
    fake.users[0]!.lastLoginAt = null;
    await openDetail('u1', 'Ana');
    const card = ficha();
    expect(within(card).getByText('Último ingreso').nextSibling?.textContent).toBe('Nunca entró');
  });

  it('shows Nombre, Email, Conjuntos and Estado with sets and groups per person', async () => {
    renderPage();
    await screen.findByText('ana@acme.test');
    const table = screen.getByRole('table');
    expect(within(table).getAllByRole('columnheader').map((h) => h.textContent)).toEqual([
      'Persona',
      'Conjuntos',
      'Último ingreso',
      'Estado',
      'Acciones',
    ]);
    const ana = within(table).getByText('ana@acme.test').closest('tr')!;
    await waitFor(() => expect(within(ana).getByText('Ventas')).toBeTruthy());
    expect(within(ana).getByText('Equipo comercial')).toBeTruthy();
    expect(within(ana).getByText('Activo')).toBeTruthy();
    const baja = within(table).getByText('baja@acme.test').closest('tr')!;
    expect(within(baja).getByText('Inactivo')).toBeTruthy();
    expect(within(baja).getByText('Sin conjuntos')).toBeTruthy();
    expect(screen.queryByText('Invitación pendiente')).toBeNull();
  });

  it('searches by name or email', async () => {
    renderPage();
    await screen.findByText('ana@acme.test');
    fireEvent.change(screen.getByRole('searchbox', { name: 'Buscar usuarios' }), { target: { value: 'baja@' } });
    await waitFor(() => expect(screen.queryByText('ana@acme.test')).toBeNull());
    expect(screen.getByText('baja@acme.test')).toBeTruthy();
    fireEvent.change(screen.getByRole('searchbox', { name: 'Buscar usuarios' }), { target: { value: 'ANA' } });
    await waitFor(() => expect(screen.getByText('ana@acme.test')).toBeTruthy());
    expect(screen.queryByText('baja@acme.test')).toBeNull();
  });

  it('filters by state', async () => {
    renderPage();
    await screen.findByText('ana@acme.test');
    fireEvent.change(screen.getByLabelText('Estado'), { target: { value: 'inactive' } });
    expect(screen.queryByText('ana@acme.test')).toBeNull();
    expect(screen.getByText('baja@acme.test')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Estado'), { target: { value: 'active' } });
    expect(screen.getByText('ana@acme.test')).toBeTruthy();
    expect(screen.queryByText('baja@acme.test')).toBeNull();
  });

  it('shows the name over the address in one cell and counts at the bottom', async () => {
    renderPage();
    await screen.findByText('ana@acme.test');
    const cell = screen.getByText('ana@acme.test').closest('td')!;
    expect(within(cell).getByRole('button', { name: 'Abrir a Ana' })).toBeTruthy();
    expect(screen.getByText('2 de 2 usuarios')).toBeTruthy();
  });

  it('sorts by person', async () => {
    renderPage();
    await screen.findByText('ana@acme.test');
    const names = () => screen.getAllByRole('button', { name: /^Abrir a / }).map((b) => b.textContent);
    const header = within(screen.getByRole('table')).getByRole('button', { name: /Persona/ });
    fireEvent.click(header);
    expect(names()).toEqual(['Ana', 'Baja']);
    fireEvent.click(header);
    expect(names()).toEqual(['Baja', 'Ana']);
  });

  it('filters by the set or group each person holds, with data already loaded', async () => {
    renderPage();
    await screen.findByText('ana@acme.test');
    const filter = screen.getByLabelText('Conjunto') as HTMLSelectElement;
    await waitFor(() => expect(filter.disabled).toBe(false));
    const requests = vi.mocked(fetch).mock.calls.length;
    fireEvent.change(filter, { target: { value: 'set:ventas' } });
    expect(screen.getByText('ana@acme.test')).toBeTruthy();
    expect(screen.queryByText('baja@acme.test')).toBeNull();
    fireEvent.change(filter, { target: { value: 'group:externos' } });
    expect(screen.getByText('Ninguna persona coincide con la búsqueda.')).toBeTruthy();
    expect(screen.getByText('0 de 2 usuarios')).toBeTruthy();
    expect(vi.mocked(fetch).mock.calls.length).toBe(requests);
  });

  it('nobody found: one press clears the search and the filters and leaves the focus on the search box', async () => {
    const offer = () => screen.queryAllByRole('button', { name: 'Quitar búsqueda y filtros' });
    window.history.replaceState(null, '', '/?q=nadie&estado=inactivos&conjunto=set%3Aventas&orden=persona');
    renderPage();
    await screen.findByText('Ninguna persona coincide con la búsqueda.');
    await waitFor(() => expect((screen.getByLabelText('Conjunto') as HTMLSelectElement).value).toBe('set:ventas'));
    offer()[0]!.focus();
    fireEvent.click(offer()[0]!);
    expect(window.location.search).toBe('?orden=persona');
    expect(screen.getByText('2 de 2 usuarios')).toBeTruthy();
    expect(offer()).toEqual([]);
    expect(document.activeElement).toBe(screen.getByLabelText('Buscar usuarios'));
  });

  it('offers to clear with only a filter too, and nothing while there is no search or filter', async () => {
    fake.users = [fake.users[0]!];
    renderPage();
    await screen.findByText('ana@acme.test');
    expect(screen.queryByRole('button', { name: 'Quitar búsqueda y filtros' })).toBeNull();
    fireEvent.change(screen.getByLabelText('Estado'), { target: { value: 'inactive' } });
    expect(screen.getAllByRole('button', { name: 'Quitar búsqueda y filtros' }).length).toBeGreaterThan(0);
    cleanup();
    window.history.replaceState(null, '', '/');
    fake.users = [];
    renderPage();
    await screen.findByText('Todavía no hay usuarios.');
    expect(screen.queryByRole('button', { name: 'Quitar búsqueda y filtros' })).toBeNull();
  });

  it('the row menu opens the person', async () => {
    renderPage();
    await screen.findByText('ana@acme.test');
    fireEvent.click(screen.getByRole('button', { name: 'Acciones de «Ana»' }));
    expect(nav.pushes).toEqual([]);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Ver' }));
    expect(nav.pushes).toEqual(['/setup/administracion/users?usuario=u1']);
  });

  it('a row opens the detail through ?usuario= and back returns to the list', async () => {
    renderPage();
    await screen.findByText('ana@acme.test');
    fireEvent.click(screen.getByText('ana@acme.test').closest('tr')!);
    expect(nav.pushes).toEqual(['/setup/administracion/users?usuario=u1']);
    expect(await screen.findByRole('heading', { level: 1, name: 'Ana' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Usuarios' }).getAttribute('href')).toBe('/setup/administracion/users');
    act(() => nav.set(''));
    expect(await screen.findByRole('table')).toBeTruthy();
    expect(screen.queryByRole('heading', { level: 1, name: 'Ana' })).toBeNull();
  });

  it('a 403 from the list shows the permission notice', async () => {
    (fetch as unknown as ReturnType<typeof vi.fn>).mockImplementationOnce(async () =>
      problem(403, 'FORBIDDEN', 'forbidden'),
    );
    renderPage();
    expect((await screen.findByRole('alert')).textContent).toContain('No tenés permiso');
  });

  it('a failed list shows an error with Reintentar that loads it again', async () => {
    (fetch as unknown as ReturnType<typeof vi.fn>).mockImplementationOnce(async () =>
      problem(500, 'INTERNAL', 'se rompió'),
    );
    renderPage();
    const alert = await screen.findByRole('alert');
    fireEvent.click(within(alert).getByRole('button', { name: 'Reintentar' }));
    expect(await screen.findByText('ana@acme.test')).toBeTruthy();
  });
});

describe('Setup › Usuarios: Nuevo usuario', () => {
  it('describes the dialog and offers the permission sets as a multi-select, with no password field', async () => {
    const dialog = await openForm();
    expect(dialog.getAttribute('aria-describedby')).toBeTruthy();
    expect(await within(dialog).findByRole('checkbox', { name: 'Ventas' })).toBeTruthy();
    expect(within(dialog).getByRole('checkbox', { name: 'Soporte' })).toBeTruthy();
    expect(dialog.querySelector('input[type="password"]')).toBeNull();
  });

  it('each set says what it is for when it has a description, and the form fills the phone', async () => {
    const dialog = await openForm();
    const ventas = await within(dialog).findByRole('checkbox', { name: 'Ventas' });
    const ids = ventas.getAttribute('aria-describedby')!;
    expect(document.getElementById(ids)!.textContent).toBe('Pedidos y documentos');
    expect(within(dialog).getByRole('checkbox', { name: 'Soporte' }).getAttribute('aria-describedby')).toBeNull();
    expect(screen.getByTestId('modal-shell-root').getAttribute('data-mobile-sheet')).toBe('true');
    expect(within(dialog).getByText('Con este correo va a entrar.')).toBeTruthy();
  });

  it('success: posts name, email and chosen sets, announces the invitation and lists the new user', async () => {
    const dialog = await openForm();
    fillForm(dialog, 'Carla', ' carla@acme.test ');
    fireEvent.click(await within(dialog).findByRole('checkbox', { name: 'Soporte' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Crear usuario' }));

    expect(await screen.findByText('Le enviamos la invitación a carla@acme.test')).toBeTruthy();
    expect(fake.invites).toEqual([
      { name: 'Carla', email: 'carla@acme.test', permissionSetKeys: ['soporte'] },
    ]);
    expect(screen.queryByRole('dialog', { name: 'Nuevo usuario' })).toBeNull();
    expect(await screen.findByText('carla@acme.test')).toBeTruthy();
  });

  it('offers «Enviar la invitación ahora» checked by default, with its helper text', async () => {
    const dialog = await openForm();
    const box = within(dialog).getByRole('checkbox', { name: 'Enviar la invitación ahora' }) as HTMLInputElement;
    expect(box.checked).toBe(true);
    expect(
      within(dialog).getByText('Si no, la mandás después desde su ficha.'),
    ).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: 'Crear usuario' })).toBeTruthy();
  });

  it('unchecked: posts sendInvitation false, says no invitation went out and lists the user', async () => {
    const dialog = await openForm();
    fillForm(dialog, 'Carla', 'carla@acme.test');
    fireEvent.click(within(dialog).getByRole('checkbox', { name: 'Enviar la invitación ahora' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Crear usuario' }));

    expect(await screen.findByText(/Creamos a carla@acme.test sin enviarle la invitación/)).toBeTruthy();
    expect(fake.invites).toEqual([
      { name: 'Carla', email: 'carla@acme.test', permissionSetKeys: [], sendInvitation: false },
    ]);
    expect(screen.queryByText(/Le enviamos la invitación/)).toBeNull();
    expect(screen.queryByRole('dialog', { name: 'Nuevo usuario' })).toBeNull();
    expect(await screen.findByText('carla@acme.test')).toBeTruthy();
  });

  it('503 EMAIL_NOT_SENT: tells the admin the user exists and to resend, and lists the user', async () => {
    fake.inviteReply = { status: 503, body: { code: 'EMAIL_NOT_SENT', message: 'no mail' } };
    const dialog = await openForm();
    fillForm(dialog, 'Carla', 'carla@acme.test');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Crear usuario' }));

    expect(
      await screen.findByText(
        'Creamos el usuario pero no pudimos enviar el correo. Probá «Reenviar invitación».',
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/Le enviamos la invitación/)).toBeNull();
    expect(screen.queryByRole('dialog', { name: 'Nuevo usuario' })).toBeNull();
  });

  it('409: inline error on the email, the dialog stays open with what was typed', async () => {
    fake.inviteReply = { status: 409, body: { code: 'CONFLICT', message: 'a user with this email already exists' } };
    const dialog = await openForm();
    fillForm(dialog, 'Ana bis', 'ana@acme.test');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Crear usuario' }));

    const email = within(dialog).getByLabelText('Correo') as HTMLInputElement;
    await waitFor(() => expect(email.getAttribute('aria-invalid')).toBe('true'));
    expect(within(dialog).getByText('Ya existe un usuario con ese correo.')).toBeTruthy();
    expect(email.value).toBe('ana@acme.test');
    expect(screen.queryByText(/Le enviamos la invitación/)).toBeNull();
  });
});

const permissionsCard = () => screen.getByRole('region', { name: 'Permisos asignados' });
const rowOf = (name: string) => within(permissionsCard()).getByText(name).closest('li') as HTMLElement;

async function chooseInAssign(kind: 'Conjuntos' | 'Grupos', option: string) {
  fireEvent.click(screen.getByRole('button', { name: 'Asignar conjunto o grupo' }));
  const dialog = await screen.findByRole('dialog', { name: 'Asignar permisos' });
  expect(dialog.getAttribute('aria-describedby')).toBeTruthy();
  expect(within(dialog).getByRole('heading', { name: kind })).toBeTruthy();
  fireEvent.click(await within(dialog).findByRole('radio', { name: new RegExp(option) }));
  return dialog;
}

describe('Setup › Usuarios: detalle (dos columnas)', () => {
  it('header: the name is the only title, over the address, with the way back to the list', async () => {
    await openDetail('u1', 'Ana');
    expect(screen.getAllByRole('heading', { level: 1 }).map((h) => h.textContent)).toEqual(['Ana']);
    expect(screen.queryByRole('button', { name: 'Volver a usuarios' })).toBeNull();
    const crumbs = screen.getByRole('navigation', { name: /migas|ruta|breadcrumb/i });
    expect(within(crumbs).getByRole('link', { name: 'Usuarios' }).getAttribute('href')).toBe(
      '/setup/administracion/users',
    );
    expect(within(crumbs).queryByText('Administración')).toBeNull();
  });

  it('the panel states the facts the list returns and nothing else', async () => {
    await openDetail('u1', 'Ana');
    const card = ficha();
    await waitFor(() => expect(within(card).getByText('1 grupo y 1 conjunto')).toBeTruthy());
    expect(within(card).getAllByRole('term').map((t) => t.textContent)).toEqual([
      'Estado',
      'Último ingreso',
      'Permisos asignados',
      'Tiene cuenta desde',
    ]);
    expect(within(card).getByText('Diciembre de 2025')).toBeTruthy();
  });

  it('Qué puede hacer sums up the effective permissions and opens the full detail', async () => {
    await openDetail('u1', 'Ana');
    const can = () => screen.getByRole('region', { name: 'Qué puede hacer' });
    await waitFor(() =>
      expect(within(can()).getAllByRole('listitem').map((li) => li.textContent)).toEqual([
        'Ve: Documentos de Arconte y ProductoNo puede cambiarlos',
        'Ve y elimina: Pedido',
        'No entra a ArconteTiene permisos adentro que así no puede usar',
      ]),
    );
    expect(within(can()).queryByRole('table')).toBeNull();
    fireEvent.click(within(can()).getByRole('button', { name: 'Ver detalle' }));
    expect(within(can()).getByRole('table', { name: 'Apps y acciones' })).toBeTruthy();
    fireEvent.click(within(can()).getByRole('button', { name: 'Ver resumen' }));
    expect(within(can()).queryByRole('table')).toBeNull();
  });

  it('Permisos asignados mixes groups and sets, each with its label and one plain line', async () => {
    await openDetail('u1', 'Ana');
    await waitFor(() => expect(within(permissionsCard()).getByText('Ventas')).toBeTruthy());
    const ventas = rowOf('Ventas');
    expect(within(ventas).getByText('Conjunto')).toBeTruthy();
    expect(within(ventas).getByText('Permite trabajar con Documentos de Arconte y Pedido.')).toBeTruthy();
    const equipo = rowOf('Equipo comercial');
    expect(within(equipo).getByText('Grupo')).toBeTruthy();
    expect(within(equipo).getByText('Suma «Catálogo» con 1 excepción.')).toBeTruthy();
    expect(within(permissionsCard()).getAllByRole('listitem')).toHaveLength(2);
  });

  it('shows no expiration and no technical text anywhere', async () => {
    await openDetail('u1', 'Ana');
    await waitFor(() => expect(within(permissionsCard()).getByText('Ventas')).toBeTruthy());
    const text = document.body.textContent ?? '';
    expect(text).not.toMatch(/venc|expira/i);
    expect(text).not.toMatch(/orders:|arconte_documents|tool\.|tab\.|\/api\//);
    expect(screen.queryByLabelText(/Vence/)).toBeNull();
  });

  it('empty state when the person holds nothing', async () => {
    await openDetail('u2', 'Baja');
    expect(await screen.findByText('Todavía no tiene permisos')).toBeTruthy();
    expect(within(permissionsCard()).queryAllByRole('listitem')).toHaveLength(0);
  });

  it('Asignar: picks a set and assigns it (no expiration), then lists it', async () => {
    await openDetail('u1', 'Ana');
    await waitFor(() => expect(within(permissionsCard()).getByText('Ventas')).toBeTruthy());
    const dialog = await chooseInAssign('Conjuntos', 'Soporte');
    expect(within(dialog).queryByRole('radio', { name: /Ventas/ })).toBeNull();
    expect(fake.calls).toEqual([]);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Asignar' }));

    expect(await screen.findByText('Agregamos «Soporte» a Ana.')).toBeTruthy();
    expect(fake.calls).toEqual([{ method: 'POST', url: '/api/setup/users/u1/permission-sets/soporte', body: {} }]);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Asignar permisos' })).toBeNull());
    await waitFor(() => expect(within(rowOf('Soporte')).getByText('Conjunto')).toBeTruthy());
  });

  it('Asignar: picks a group and assigns it', async () => {
    await openDetail('u2', 'Baja');
    await screen.findByText('Todavía no tiene permisos');
    const dialog = await chooseInAssign('Grupos', 'Externos');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Asignar' }));
    expect(await screen.findByText('Agregamos «Externos» a Baja.')).toBeTruthy();
    expect(fake.calls).toEqual([{ method: 'POST', url: '/api/setup/users/u2/permission-set-groups/externos', body: {} }]);
    await waitFor(() => expect(within(rowOf('Externos')).getByText('Grupo')).toBeTruthy());
  });

  it('Asignar stays disabled until something is picked and cancel assigns nothing', async () => {
    await openDetail('u2', 'Baja');
    await screen.findByText('Todavía no tiene permisos');
    fireEvent.click(screen.getByRole('button', { name: 'Asignar conjunto o grupo' }));
    const dialog = await screen.findByRole('dialog', { name: 'Asignar permisos' });
    expect((within(dialog).getByRole('button', { name: 'Asignar' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancelar' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(fake.calls).toEqual([]);
  });

  it('the assign window searches sets and groups by name', async () => {
    await openDetail('u2', 'Baja');
    await screen.findByText('Todavía no tiene permisos');
    fireEvent.click(screen.getByRole('button', { name: 'Asignar conjunto o grupo' }));
    const dialog = await screen.findByRole('dialog', { name: 'Asignar permisos' });
    const names = () => within(dialog).queryAllByRole('radio').map((r) => r.closest('label')!.querySelector('[id]')!.textContent);
    expect(names()).toEqual(['Ventas', 'Soporte', 'Catálogo', 'Equipo comercial', 'Externos']);
    fireEvent.change(within(dialog).getByRole('searchbox'), { target: { value: 'CATÁ' } });
    expect(names()).toEqual(['Catálogo']);
    fireEvent.change(within(dialog).getByRole('searchbox'), { target: { value: 'zzz' } });
    expect(names()).toEqual([]);
    expect(within(dialog).getByText('Nada coincide con la búsqueda.')).toBeTruthy();
    expect(fake.calls).toEqual([]);
  });

  it('a failed assignment keeps the modal and the toast Reintentar repeats it', async () => {
    await openDetail('u2', 'Baja');
    await screen.findByText('Todavía no tiene permisos');
    const dialog = await chooseInAssign('Conjuntos', 'Soporte');
    fake.mutateReply = { status: 500, body: { code: 'INTERNAL', message: 'falló el servidor' } };
    fireEvent.click(within(dialog).getByRole('button', { name: 'Asignar' }));
    expect(await screen.findByText('Ocurrió un error en el servidor. Intentá de nuevo.')).toBeTruthy();
    fake.mutateReply = null;
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    });
    expect(await screen.findByText('Agregamos «Soporte» a Baja.')).toBeTruthy();
    expect(fake.calls.map((c) => c.method)).toEqual(['POST', 'POST']);
  });

  it('row menu «Quitar» confirms with a description, revokes the set and toasts', async () => {
    await openDetail('u1', 'Ana');
    await waitFor(() => expect(within(permissionsCard()).getByText('Ventas')).toBeTruthy());
    fireEvent.click(within(rowOf('Ventas')).getByRole('button', { name: 'Acciones de «Ventas»' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Quitar' }));
    const dialog = await confirmDialog('Quitar conjunto');
    expect(dialog.getAttribute('aria-describedby')).toBeTruthy();
    expect(fake.calls).toEqual([]);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Quitar' }));
    expect(await screen.findByText('Quitamos «Ventas» a Ana.')).toBeTruthy();
    expect(fake.calls).toEqual([{ method: 'DELETE', url: '/api/setup/users/u1/permission-sets/ventas', body: undefined }]);
    await waitFor(() => expect(within(permissionsCard()).queryByText('Ventas')).toBeNull());
  });

  it('row menu «Quitar» on a group revokes the group; cancelling changes nothing', async () => {
    await openDetail('u1', 'Ana');
    await waitFor(() => expect(within(permissionsCard()).getByText('Equipo comercial')).toBeTruthy());
    fireEvent.click(within(rowOf('Equipo comercial')).getByRole('button', { name: 'Acciones de «Equipo comercial»' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Quitar' }));
    fireEvent.click(within(await confirmDialog('Quitar grupo')).getByRole('button', { name: 'Cancelar' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(fake.calls).toEqual([]);

    fireEvent.click(within(rowOf('Equipo comercial')).getByRole('button', { name: 'Acciones de «Equipo comercial»' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Quitar' }));
    fireEvent.click(within(await confirmDialog('Quitar grupo')).getByRole('button', { name: 'Quitar' }));
    expect(await screen.findByText('Quitamos «Equipo comercial» a Ana.')).toBeTruthy();
    expect(fake.calls).toEqual([
      { method: 'DELETE', url: '/api/setup/users/u1/permission-set-groups/equipo', body: undefined },
    ]);
  });

  it.each([
    ['Ventas', '/setup/administracion/permission-sets?key=ventas'],
    ['Equipo comercial', '/setup/administracion/permission-set-groups?key=equipo'],
  ])('row menu «Ver» opens «%s»', async (name, href) => {
    await openDetail('u1', 'Ana');
    await waitFor(() => expect(within(permissionsCard()).getByText(name)).toBeTruthy());
    fireEvent.click(within(rowOf(name)).getByRole('button', { name: `Acciones de «${name}»` }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Ver' }));
    expect(nav.pushes.at(-1)).toBe(href);
    expect(fake.calls).toEqual([]);
  });

  it('Qué puede hacer is the same grid as in a set and subtracts the group exceptions from its sets', async () => {
    await openDetail('u1', 'Ana');
    fireEvent.click(await screen.findByRole('button', { name: 'Ver detalle' }));
    const can = screen.getByRole('region', { name: 'Qué puede hacer' });
    // «Catálogo» gives ver + eliminar productos, the group exception takes «eliminar» away.
    await waitFor(() => expect(gridLines(can)).toEqual(['Documentos de Arconte · ver', 'Pedido · ver, eliminar', 'Producto · ver']));
    const apps = within(can).getByRole('table', { name: 'Apps y acciones' });
    expect(within(apps).getByRole('row', { name: /Arconte/ }).textContent).toContain('Ver documentos');
  });

  it('Qué puede hacer for someone with nothing says so', async () => {
    await openDetail('u2', 'Baja');
    await screen.findByText('Todavía no tiene permisos');
    expect(await screen.findByText('Todavía no puede hacer nada en la plataforma.')).toBeTruthy();
  });

  it('panel: initials, name, email and state', async () => {
    await openDetail('u1', 'Ana');
    const card = ficha();
    expect(within(card).getByText('A')).toBeTruthy();
    expect(within(card).getByText('Ana')).toBeTruthy();
    expect(within(card).getByText('ana@acme.test')).toBeTruthy();
    expect(within(card).getByText('Activo')).toBeTruthy();
  });

  it('nothing on the page is «Próximamente» any more: every action is a real button', async () => {
    await openDetail('u1', 'Ana');
    expect(document.body.textContent).not.toContain('Próximamente');
    for (const name of ['Cambiar correo', 'Cerrar sus sesiones', 'Desactivar']) {
      expect(screen.getByRole('button', { name }), name).toBeTruthy();
    }
    expect(fake.admin).toEqual([]);
  });

  it('send link: confirms with a description, sends, and tells which email went out', async () => {
    await openDetail('u1', 'Ana');
    fireEvent.click(screen.getByRole('button', { name: 'Enviar enlace para cambiar contraseña' }));
    const confirm = await confirmDialog('Enviar enlace');
    expect(confirm.getAttribute('aria-describedby')).toBeTruthy();
    expect(fake.links).toEqual([]);
    fireEvent.click(within(confirm).getByRole('button', { name: 'Enviar enlace' }));
    expect(await screen.findByText('Le enviamos el enlace de recuperación a ana@acme.test')).toBeTruthy();
    expect(fake.links).toEqual(['u1']);
  });

  it('an invitation resend says invitation', async () => {
    fake.linkReply = { status: 202, body: { purpose: 'invite', expiresAt: 'x' } };
    await openDetail('u1', 'Ana');
    fireEvent.click(screen.getByRole('button', { name: 'Enviar enlace para cambiar contraseña' }));
    fireEvent.click(within(await confirmDialog('Enviar enlace')).getByRole('button', { name: 'Enviar enlace' }));
    expect(await screen.findByText('Le enviamos la invitación a ana@acme.test')).toBeTruthy();
  });

  it('a user whose invitation was never sent shows «Invitación pendiente de envío» and «Enviar invitación»', async () => {
    fake.invitation.u1 = 'pending';
    await openDetail('u1', 'Ana');
    const side = document.body;
    expect(await within(side).findByText('Invitación pendiente de envío')).toBeTruthy();
    expect(within(side).queryByRole('button', { name: 'Enviar enlace para cambiar contraseña' })).toBeNull();
    fireEvent.click(within(side).getByRole('button', { name: 'Enviar invitación' }));
    const confirm = await confirmDialog('Enviar invitación');
    expect(confirm.getAttribute('aria-describedby')).toBeTruthy();
    expect(fake.links).toEqual([]);
    fireEvent.click(within(confirm).getByRole('button', { name: 'Enviar invitación' }));
    expect(await screen.findByText('Le enviamos la invitación a ana@acme.test')).toBeTruthy();
    expect(fake.links).toEqual(['u1']);
    expect(await within(side).findByRole('button', { name: 'Reenviar invitación' })).toBeTruthy();
    expect(within(side).queryByText('Invitación pendiente de envío')).toBeNull();
  });

  it('an invitation already sent offers «Reenviar invitación»', async () => {
    fake.invitation.u1 = 'sent';
    await openDetail('u1', 'Ana');
    const side = document.body;
    expect(await within(side).findByRole('button', { name: 'Reenviar invitación' })).toBeTruthy();
    expect(within(side).queryByText('Invitación pendiente de envío')).toBeNull();
  });

  it('cancelling the confirmation sends nothing', async () => {
    await openDetail('u1', 'Ana');
    fireEvent.click(screen.getByRole('button', { name: 'Enviar enlace para cambiar contraseña' }));
    fireEvent.click(within(await confirmDialog('Enviar enlace')).getByRole('button', { name: 'Cancelar' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(fake.links).toEqual([]);
  });

  it('503 EMAIL_NOT_SENT shows an error toast with Reintentar, not the success one', async () => {
    fake.linkReply = { status: 503, body: { code: 'EMAIL_NOT_SENT', message: 'x' } };
    await openDetail('u1', 'Ana');
    fireEvent.click(screen.getByRole('button', { name: 'Enviar enlace para cambiar contraseña' }));
    fireEvent.click(within(await confirmDialog('Enviar enlace')).getByRole('button', { name: 'Enviar enlace' }));
    expect(await screen.findByText('No pudimos enviar el correo. Probá de nuevo en unos minutos.')).toBeTruthy();
    expect(screen.queryByText(/Le enviamos/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Reintentar' })).toBeTruthy();
  });

  it('an inactive user explains why the link is unavailable instead of a mute disabled button', async () => {
    await openDetail('u2', 'Baja');
    expect(screen.getByText('Inactivo')).toBeTruthy();
    expect(
      screen.getByText(/Está inactivo: no se le puede enviar un enlace hasta que vuelva a estar activo/),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Enviar enlace para cambiar contraseña' })).toBeNull();
  });

  it('an unknown ?usuario= says so and offers the way back', async () => {
    nav.set('usuario=nope');
    renderPage();
    expect(await screen.findByText('No encontramos a esa persona.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Volver a usuarios' })).toBeTruthy();
  });
});

describe('Setup › Usuarios: Editar datos (panel de la ficha)', () => {
  async function openEdit() {
    nav.set('usuario=u1');
    renderPage();
    const side = await screen.findByRole('region', { name: 'Ficha de la persona' });
    fireEvent.click(within(side).getByRole('button', { name: 'Editar datos de ana@acme.test' }));
    return await screen.findByRole('dialog', { name: 'Editar datos' });
  }
  const type = (dialog: HTMLElement, label: string, value: string) =>
    fireEvent.change(within(dialog).getByLabelText(label), { target: { value } });
  const save = (dialog: HTMLElement) => fireEvent.click(within(dialog).getByRole('button', { name: 'Guardar' }));

  it('opens a described dialog, saves the three trimmed and shows them in the panel', async () => {
    const dialog = await openEdit();
    expect(dialog.getAttribute('aria-describedby')).toBeTruthy();
    // What nobody told is not in the panel, not even empty.
    expect(within(ficha()).queryByText('Cargo')).toBeNull();
    expect(within(ficha()).queryByText('Teléfono')).toBeNull();
    expect((within(dialog).getByLabelText('Nombre') as HTMLInputElement).value).toBe('Ana');
    type(dialog, 'Nombre', '  Ana María  ');
    type(dialog, 'Cargo (opcional)', ' Encargada ');
    type(dialog, 'Teléfono (opcional)', '+54 341 555-0198');
    save(dialog);

    expect(await screen.findByText('Guardamos los datos de Ana María')).toBeTruthy();
    expect(fake.renames).toEqual([{ id: 'u1', displayName: 'Ana María', jobTitle: 'Encargada', phone: '+54 341 555-0198' }]);
    expect(screen.queryByRole('dialog', { name: 'Editar datos' })).toBeNull();
    await waitFor(() => expect(within(ficha()).getByText('Ana María')).toBeTruthy());
    expect(within(ficha()).getByText('Encargada')).toBeTruthy();
    expect(within(ficha()).getByRole('link', { name: '+54 341 555-0198' }).getAttribute('href')).toBe('tel:+543415550198');
  });

  it('refuses bad values in the dialog and never sends them; unchanged closes without sending', async () => {
    const dialog = await openEdit();
    for (const [label, bad] of [['Nombre', '   '], ['Nombre', 'x'.repeat(121)], ['Teléfono (opcional)', 'llamame']]) {
      type(dialog, label, bad);
      save(dialog);
      expect(await within(dialog).findAllByRole('alert')).toBeTruthy();
    }
    expect(screen.getByRole('dialog', { name: 'Editar datos' })).toBeTruthy();
    type(dialog, 'Nombre', 'Ana');
    type(dialog, 'Teléfono (opcional)', '');
    save(dialog);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Editar datos' })).toBeNull());
    expect(fake.renames).toEqual([]);
  });

  it('a 404 keeps the dialog open and says the person no longer exists', async () => {
    fake.renameReply = { status: 404, body: { code: 'USER_NOT_FOUND', message: 'gone' } };
    const dialog = await openEdit();
    type(dialog, 'Nombre', 'Nueva');
    save(dialog);
    expect(await within(dialog).findByText('Esa persona ya no existe.')).toBeTruthy();
    expect(screen.getByRole('dialog', { name: 'Editar datos' })).toBeTruthy();
  });
});

describe('Setup › Usuarios: administrar a la persona (ficha)', () => {
  const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
  const toastButton = (name: string) => screen.findByRole('button', { name });

  describe('Cambiar email', () => {
    async function openEmail() {
      await openDetail('u1', 'Ana');
      press('Cambiar correo');
      return await screen.findByRole('dialog', { name: 'Cambiar correo' });
    }

    it('explains the flow, posts the trimmed email, toasts and leaves a visible «Cambio pendiente»', async () => {
      const dialog = await openEmail();
      expect(dialog.getAttribute('aria-describedby')).toBeTruthy();
      expect(
        within(dialog).getByText(
          'Le mandamos un enlace que vence en 24 horas, y un aviso al actual.',
        ),
      ).toBeTruthy();
      fireEvent.change(within(dialog).getByLabelText('Correo nuevo'), { target: { value: ' nuevo@acme.test ' } });
      fireEvent.click(within(dialog).getByRole('button', { name: 'Enviar enlace' }));

      expect(await screen.findByText('Le mandamos el enlace a nuevo@acme.test')).toBeTruthy();
      expect(fake.admin).toEqual([{ method: 'POST', url: '/api/setup/users/u1/email', body: { email: 'nuevo@acme.test' } }]);
      expect(screen.queryByRole('dialog', { name: 'Cambiar correo' })).toBeNull();
      expect(within(ficha()).getByRole('status').textContent).toMatch(/Cambio pendiente.*nuevo@acme.test/);
      // Until confirmed the person keeps the current email.
      expect(within(ficha()).getByText('ana@acme.test')).toBeTruthy();
    });

    it('refuses an invalid address and the same address without calling the backend', async () => {
      const dialog = await openEmail();
      const input = within(dialog).getByLabelText('Correo nuevo');
      fireEvent.change(input, { target: { value: 'no-es-un-correo' } });
      fireEvent.click(within(dialog).getByRole('button', { name: 'Enviar enlace' }));
      expect((await within(dialog).findByRole('alert')).textContent).toBe('Escribí un correo válido.');
      fireEvent.change(input, { target: { value: 'ANA@acme.test' } });
      fireEvent.click(within(dialog).getByRole('button', { name: 'Enviar enlace' }));
      await waitFor(() => expect(within(dialog).getByRole('alert').textContent).toBe('Ese ya es su correo actual.'));
      expect(fake.admin).toEqual([]);
    });

    it.each([
      ['EMAIL_IN_USE', 409, 'Ese correo ya lo usa otra persona de la organización.'],
      ['EMAIL_NOT_SENT', 503, 'No pudimos enviar el correo. Probá de nuevo en unos minutos.'],
      ['USER_INACTIVE', 409, 'Está inactivo: primero reactivalo para cambiarle el correo.'],
      ['USER_NOT_FOUND', 404, 'Esa persona ya no existe.'],
      ['VALIDATION_ERROR', 400, 'Escribí un correo válido.'],
    ])('%s is shown in plain Spanish inside the dialog, which stays open, with no pending note', async (code, status, text) => {
      fake.adminReply.email = { status, body: { code, message: 'detalle técnico' } };
      const dialog = await openEmail();
      fireEvent.change(within(dialog).getByLabelText('Correo nuevo'), { target: { value: 'nuevo@acme.test' } });
      fireEvent.click(within(dialog).getByRole('button', { name: 'Enviar enlace' }));
      expect((await within(dialog).findByRole('alert')).textContent).toBe(text);
      expect(screen.getByRole('dialog', { name: 'Cambiar correo' })).toBeTruthy();
      expect(screen.queryByText(/Cambio pendiente/)).toBeNull();
      expect(document.body.textContent).not.toMatch(/EMAIL_|USER_|detalle técnico/);
    });

    it('an inactive person has no email change: it explains why', async () => {
      await openDetail('u2', 'Baja');
      expect(screen.queryByRole('button', { name: 'Cambiar correo' })).toBeNull();
      expect(within(ficha()).getByText(/Está inactivo: reactivalo para poder cambiarle el correo/)).toBeTruthy();
    });
  });

  describe('Cerrar sesiones', () => {
    it('confirms with a description, posts, toasts and keeps the person in place', async () => {
      await openDetail('u1', 'Ana');
      press('Cerrar sus sesiones');
      const confirm = await confirmDialog('Cerrar sesiones');
      expect(confirm.getAttribute('aria-describedby')).toBeTruthy();
      expect(within(confirm).getByText(/cierra la sesión de Ana en todos sus dispositivos ahora mismo/)).toBeTruthy();
      expect(fake.admin).toEqual([]);
      fireEvent.click(within(confirm).getByRole('button', { name: 'Cerrar sesiones' }));
      expect(await screen.findByText('Cerramos las sesiones de Ana.')).toBeTruthy();
      expect(fake.admin).toEqual([{ method: 'POST', url: '/api/setup/users/u1/sessions/revoke', body: undefined }]);
      expect(logout).not.toHaveBeenCalled();
    });

    it('cancelling closes nothing', async () => {
      await openDetail('u1', 'Ana');
      press('Cerrar sus sesiones');
      fireEvent.click(within(await confirmDialog('Cerrar sesiones')).getByRole('button', { name: 'Cancelar' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(fake.admin).toEqual([]);
    });

    it('for yourself it warns that you are signed out too and, after it works, leaves for the login', async () => {
      fake.meEmail = 'ana@acme.test';
      await openDetail('u1', 'Ana');
      await waitFor(() => expect(fetch).toHaveBeenCalledWith('/api/auth/me', expect.anything()));
      press('Cerrar sus sesiones');
      const confirm = await confirmDialog('Cerrar sesiones');
      await waitFor(() => expect(within(confirm).getByText(/También vas a salir vos/)).toBeTruthy());
      fireEvent.click(within(confirm).getByRole('button', { name: 'Cerrar sesiones' }));
      await waitFor(() => expect(logout).toHaveBeenCalledTimes(1));
      expect(fake.admin).toHaveLength(1);
    });

    it('an error is a plain toast with Reintentar that repeats the call', async () => {
      fake.adminReply.sessions = { status: 500, body: { code: 'INTERNAL', message: 'boom stack' } };
      await openDetail('u1', 'Ana');
      press('Cerrar sus sesiones');
      fireEvent.click(within(await confirmDialog('Cerrar sesiones')).getByRole('button', { name: 'Cerrar sesiones' }));
      expect(await screen.findByText('No pudimos cerrar las sesiones. Probá de nuevo.')).toBeTruthy();
      expect(document.body.textContent).not.toMatch(/boom|INTERNAL/);
      delete fake.adminReply.sessions;
      fireEvent.click(await toastButton('Reintentar'));
      expect(await screen.findByText('Cerramos las sesiones de Ana.')).toBeTruthy();
      expect(fake.admin).toHaveLength(2);
    });
  });

  describe('Desactivar y reactivar', () => {
    it('Desactivar confirms with the consequences, posts, and the state pill and the button change', async () => {
      await openDetail('u1', 'Ana');
      press('Desactivar');
      const confirm = await confirmDialog('Desactivar a Ana');
      expect(confirm.getAttribute('aria-describedby')).toBeTruthy();
      expect(within(confirm).getByText(/no va a poder entrar/)).toBeTruthy();
      expect(within(confirm).getByText(/cierran ahora mismo/)).toBeTruthy();
      expect(within(confirm).getByText(/se conservan/)).toBeTruthy();
      expect(fake.admin).toEqual([]);
      fireEvent.click(within(confirm).getByRole('button', { name: 'Desactivar' }));

      expect(await screen.findByText('Desactivamos a Ana.')).toBeTruthy();
      expect(fake.admin).toEqual([{ method: 'POST', url: '/api/setup/users/u1/deactivate', body: undefined }]);
      await waitFor(() => expect(within(ficha()).getByText('Inactivo')).toBeTruthy());
      expect(screen.getByRole('button', { name: 'Reactivar' })).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Desactivar' })).toBeNull();
    });

    it('an inactive person shows Reactivar, which posts and brings the Activo state back', async () => {
      await openDetail('u2', 'Baja');
      expect(screen.queryByRole('button', { name: 'Desactivar' })).toBeNull();
      press('Reactivar');
      const confirm = await confirmDialog('Reactivar a Baja');
      expect(confirm.getAttribute('aria-describedby')).toBeTruthy();
      expect(within(confirm).getByText(/misma contraseña/)).toBeTruthy();
      fireEvent.click(within(confirm).getByRole('button', { name: 'Reactivar' }));
      expect(await screen.findByText('Reactivamos a Baja.')).toBeTruthy();
      expect(fake.admin).toEqual([{ method: 'POST', url: '/api/setup/users/u2/reactivate', body: undefined }]);
      await waitFor(() => expect(within(ficha()).getByText('Activo')).toBeTruthy());
      expect(screen.getByRole('button', { name: 'Desactivar' })).toBeTruthy();
    });

    it('cancelling changes nothing', async () => {
      await openDetail('u1', 'Ana');
      press('Desactivar');
      fireEvent.click(within(await confirmDialog('Desactivar a Ana')).getByRole('button', { name: 'Cancelar' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(fake.admin).toEqual([]);
      expect(within(ficha()).getByText('Activo')).toBeTruthy();
    });

    it('yourself: no Desactivar, a short reason instead', async () => {
      fake.meEmail = 'Ana@acme.test';
      await openDetail('u1', 'Ana');
      await waitFor(() => expect(screen.queryByRole('button', { name: 'Desactivar' })).toBeNull());
      expect(screen.getByText('No podés desactivar tu propia cuenta.')).toBeTruthy();
    });

    it.each([
      ['LAST_SETUP_MANAGER', 'No se puede desactivar: es la única persona que administra la configuración. Dale ese permiso a otra persona primero.'],
      ['CANNOT_DEACTIVATE_SELF', 'No podés desactivar tu propia cuenta.'],
      ['USER_NOT_FOUND', 'Esa persona ya no existe.'],
    ])('%s becomes a plain toast and the person stays active', async (code, text) => {
      fake.adminReply.deactivate = { status: code === 'USER_NOT_FOUND' ? 404 : 409, body: { code, message: 'x' } };
      await openDetail('u1', 'Ana');
      press('Desactivar');
      fireEvent.click(within(await confirmDialog('Desactivar a Ana')).getByRole('button', { name: 'Desactivar' }));
      const toasts = await screen.findAllByText(text);
      expect(toasts.length).toBeGreaterThan(0);
      expect(document.body.textContent).not.toMatch(/LAST_SETUP|CANNOT_DEACT|USER_NOT/);
      expect(within(ficha()).getByText('Activo')).toBeTruthy();
    });

    it('a server failure offers Reintentar, which repeats the deactivation', async () => {
      fake.adminReply.deactivate = { status: 500, body: { code: 'INTERNAL', message: 'x' } };
      await openDetail('u1', 'Ana');
      press('Desactivar');
      fireEvent.click(within(await confirmDialog('Desactivar a Ana')).getByRole('button', { name: 'Desactivar' }));
      expect(await screen.findByText('No pudimos desactivar a Ana. Probá de nuevo.')).toBeTruthy();
      delete fake.adminReply.deactivate;
      fireEvent.click(await toastButton('Reintentar'));
      expect(await screen.findByText('Desactivamos a Ana.')).toBeTruthy();
    });
  });

  it('no technical text anywhere in the detail', async () => {
    await openDetail('u1', 'Ana');
    expect(document.body.textContent).not.toMatch(/\b[A-Z]{2,}_[A-Z_]+\b|\/api\/|Próximamente/);
  });
});

describe('the link to a person (S19e)', () => {
  it('opens that person', async () => {
    nav.set(userPageHref('u1').split('?')[1]!);
    renderPage();
    expect(await screen.findByRole('heading', { level: 1, name: 'Ana' })).toBeTruthy();
  });
});
