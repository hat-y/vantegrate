// @vitest-environment jsdom
import React from 'react';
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

import { UsersPage } from '../UsersPage';

type Assignment = { userId: string; email: string; displayName: string; grantedAt: string; expirationDate?: string };
type Fake = {
  users: { id: string; email: string; displayName: string; isActive: boolean; createdAt: string }[];
  setAssignments: Record<string, Assignment[]>;
  groupAssignments: Record<string, Assignment[]>;
  invites: unknown[];
  links: string[];
  calls: { method: string; url: string; body: unknown }[];
  inviteReply: null | { status: number; body: unknown };
  linkReply: null | { status: number; body: unknown };
  mutateReply: null | { status: number; body: unknown };
};
let fake: Fake;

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
    inviteReply: null,
    linkReply: null,
    mutateReply: null,
  };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      if (url === '/api/setup/permission-sets') {
        return json([
          { key: 'ventas', label: 'Ventas', grants: [] },
          { key: 'soporte', label: 'Soporte', grants: [] },
        ]);
      }
      if (url === '/api/setup/permission-set-groups') {
        return json({
          groups: [
            { id: 'g1', key: 'equipo', label: 'Equipo comercial', componentSets: [], createdAt: AT, updatedAt: AT },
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
        const body = JSON.parse(String(init!.body)) as { email: string; name: string };
        fake.invites.push(body);
        if (fake.inviteReply) return json(fake.inviteReply.body, fake.inviteReply.status);
        fake.users.push({ id: 'u3', email: body.email, displayName: body.name, isActive: true, createdAt: AT });
        return json({ id: 'u3', email: body.email, displayName: body.name, permissionSetKeys: [], expiresAt: 'x' }, 201);
      }
      if (url === '/api/setup/users') return json({ users: fake.users });
      const link = /^\/api\/setup\/users\/([^/]+)\/password-link$/.exec(url);
      if (link && method === 'POST') {
        fake.links.push(link[1]);
        if (fake.linkReply) return json(fake.linkReply.body, fake.linkReply.status);
        return json({ purpose: 'reset', expiresAt: 'x' }, 202);
      }
      throw new Error(`unexpected fetch ${method} ${url}`);
    }),
  );
});
afterEach(() => {
  cleanup();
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
  fireEvent.change(within(dialog).getByLabelText('Nombre'), { target: { value: name } });
  fireEvent.change(within(dialog).getByLabelText('Correo electrónico'), { target: { value: email } });
}

async function openDetail(id: string, heading: string) {
  nav.set(`usuario=${id}`);
  renderPage();
  await screen.findByRole('heading', { level: 1, name: heading });
  await screen.findByText(/Conjuntos y grupos/);
}

const confirmDialog = (name: string) => screen.findByRole('dialog', { name });

describe('Setup › Usuarios: lista', () => {
  it('shows Nombre, Email, Conjuntos and Estado with sets and groups per person', async () => {
    renderPage();
    await screen.findByText('ana@acme.test');
    const table = screen.getByRole('table');
    expect(within(table).getAllByRole('columnheader').map((h) => h.textContent)).toEqual([
      'Nombre',
      'Email',
      'Conjuntos',
      'Estado',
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

  it('a row opens the detail through ?usuario= and back returns to the list', async () => {
    renderPage();
    await screen.findByText('ana@acme.test');
    fireEvent.click(screen.getByText('ana@acme.test').closest('tr')!);
    expect(nav.pushes).toEqual(['/setup/administracion/users?usuario=u1']);
    expect(await screen.findByRole('heading', { level: 1, name: 'Ana' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Volver a usuarios' }));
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

  it('success: posts name, email and chosen sets, announces the invitation and lists the new user', async () => {
    const dialog = await openForm();
    fillForm(dialog, 'Carla', ' carla@acme.test ');
    fireEvent.click(await within(dialog).findByRole('checkbox', { name: 'Soporte' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Crear e invitar' }));

    expect(await screen.findByText('Le enviamos la invitación a carla@acme.test')).toBeTruthy();
    expect(fake.invites).toEqual([
      { name: 'Carla', email: 'carla@acme.test', permissionSetKeys: ['soporte'] },
    ]);
    expect(screen.queryByRole('dialog', { name: 'Nuevo usuario' })).toBeNull();
    expect(await screen.findByText('carla@acme.test')).toBeTruthy();
  });

  it('503 EMAIL_NOT_SENT: tells the admin the user exists and to resend, and lists the user', async () => {
    fake.inviteReply = { status: 503, body: { code: 'EMAIL_NOT_SENT', message: 'no mail' } };
    const dialog = await openForm();
    fillForm(dialog, 'Carla', 'carla@acme.test');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Crear e invitar' }));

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
    fireEvent.click(within(dialog).getByRole('button', { name: 'Crear e invitar' }));

    const email = within(dialog).getByLabelText('Correo electrónico') as HTMLInputElement;
    await waitFor(() => expect(email.getAttribute('aria-invalid')).toBe('true'));
    expect(within(dialog).getByText('Ya existe un usuario con ese correo.')).toBeTruthy();
    expect(email.value).toBe('ana@acme.test');
    expect(screen.queryByText(/Le enviamos la invitación/)).toBeNull();
  });
});

describe('Setup › Usuarios: detalle', () => {
  it('shows name, email and state, and renders no action that needs a new backend', async () => {
    await openDetail('u1', 'Ana');
    expect(screen.getByText('ana@acme.test')).toBeTruthy();
    expect(screen.getByText('Activo')).toBeTruthy();
    for (const name of [/Cambiar email/, /Desactivar/, /Reactivar/, /Cerrar sesiones/, /Reenviar invitación/]) {
      expect(screen.queryByRole('button', { name })).toBeNull();
    }
    expect(screen.queryByText(/Último ingreso/)).toBeNull();
    expect(screen.queryByLabelText('Nombre')).toBeNull();
  });

  it('lists the direct sets and groups of the person with their expiration', async () => {
    await openDetail('u1', 'Ana');
    const sets = await screen.findByRole('list', { name: 'Conjuntos asignados' });
    expect(within(sets).getByText('Ventas')).toBeTruthy();
    expect(within(sets).getByText(/vence el 10\/05\/2030/)).toBeTruthy();
    const groups = screen.getByRole('list', { name: 'Grupos asignados' });
    expect(within(groups).getByText('Equipo comercial')).toBeTruthy();
    expect(within(groups).getByText(/sin vencimiento/)).toBeTruthy();
  });

  it('assigns a set with an optional expiration date and reflects it', async () => {
    await openDetail('u1', 'Ana');
    await screen.findByRole('list', { name: 'Conjuntos asignados' });
    fireEvent.change(screen.getByLabelText('Agregar conjunto'), { target: { value: 'soporte' } });
    fireEvent.change(screen.getByLabelText('Vence el (opcional)', { selector: '#user-set-exp' }), {
      target: { value: '2031-02-03' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Agregar conjunto' }));

    expect(await screen.findByText('Agregamos «Soporte» a Ana.')).toBeTruthy();
    expect(fake.calls).toEqual([
      {
        method: 'POST',
        url: '/api/setup/users/u1/permission-sets/soporte',
        body: { expirationDate: '2031-02-03T23:59:59Z' },
      },
    ]);
    const sets = screen.getByRole('list', { name: 'Conjuntos asignados' });
    await waitFor(() => expect(within(sets).getByText('Soporte')).toBeTruthy());
  });

  it('assigns a group without expiration', async () => {
    await openDetail('u2', 'Baja');
    await screen.findByRole('list', { name: 'Grupos asignados' }).catch(() => null);
    fireEvent.change(await screen.findByLabelText('Agregar grupo'), { target: { value: 'externos' } });
    fireEvent.click(screen.getByRole('button', { name: 'Agregar grupo' }));
    expect(await screen.findByText('Agregamos «Externos» a Baja.')).toBeTruthy();
    expect(fake.calls).toEqual([
      { method: 'POST', url: '/api/setup/users/u2/permission-set-groups/externos', body: {} },
    ]);
  });

  it('revokes a set only after confirming, with a description', async () => {
    await openDetail('u1', 'Ana');
    const sets = await screen.findByRole('list', { name: 'Conjuntos asignados' });
    fireEvent.click(within(sets).getByRole('button', { name: 'Quitar Ventas' }));
    const dialog = await confirmDialog('Quitar conjunto');
    expect(dialog.getAttribute('aria-describedby')).toBeTruthy();
    expect(fake.calls).toEqual([]);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Quitar' }));
    expect(await screen.findByText('Quitamos «Ventas» a Ana.')).toBeTruthy();
    expect(fake.calls).toEqual([{ method: 'DELETE', url: '/api/setup/users/u1/permission-sets/ventas', body: undefined }]);
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Quitar Ventas' })).toBeNull());
  });

  it('cancelling the revoke of a group changes nothing', async () => {
    await openDetail('u1', 'Ana');
    const groups = await screen.findByRole('list', { name: 'Grupos asignados' });
    fireEvent.click(within(groups).getByRole('button', { name: 'Quitar Equipo comercial' }));
    const dialog = await confirmDialog('Quitar grupo');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancelar' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(fake.calls).toEqual([]);
  });

  it('revokes a group', async () => {
    await openDetail('u1', 'Ana');
    const groups = await screen.findByRole('list', { name: 'Grupos asignados' });
    fireEvent.click(within(groups).getByRole('button', { name: 'Quitar Equipo comercial' }));
    const dialog = await confirmDialog('Quitar grupo');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Quitar' }));
    expect(await screen.findByText('Quitamos «Equipo comercial» a Ana.')).toBeTruthy();
    expect(fake.calls).toEqual([
      { method: 'DELETE', url: '/api/setup/users/u1/permission-set-groups/equipo', body: undefined },
    ]);
  });

  it('changes the expiration of a set with PATCH and clears it with null', async () => {
    await openDetail('u1', 'Ana');
    const sets = await screen.findByRole('list', { name: 'Conjuntos asignados' });
    fireEvent.click(within(sets).getByRole('button', { name: 'Cambiar vencimiento de Ventas' }));
    fireEvent.change(screen.getByLabelText('Nuevo vencimiento de Ventas'), { target: { value: '2032-12-01' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar vencimiento' }));
    expect(await screen.findByText('Actualizamos el vencimiento de «Ventas».')).toBeTruthy();
    expect(fake.calls[0]).toEqual({
      method: 'PATCH',
      url: '/api/setup/users/u1/permission-sets/ventas',
      body: { expirationDate: '2032-12-01T23:59:59Z' },
    });

    fireEvent.click(await screen.findByRole('button', { name: 'Cambiar vencimiento de Ventas' }));
    fireEvent.click(screen.getByRole('button', { name: 'Quitar vencimiento' }));
    await waitFor(() => expect(fake.calls).toHaveLength(2));
    expect(fake.calls[1].body).toEqual({ expirationDate: null });
  });

  it('a failed assignment shows an error toast whose Reintentar repeats it', async () => {
    await openDetail('u1', 'Ana');
    await screen.findByRole('list', { name: 'Conjuntos asignados' });
    fake.mutateReply = { status: 500, body: { code: 'INTERNAL', message: 'falló el servidor' } };
    fireEvent.change(screen.getByLabelText('Agregar conjunto'), { target: { value: 'soporte' } });
    fireEvent.click(screen.getByRole('button', { name: 'Agregar conjunto' }));
    expect(await screen.findByText('falló el servidor')).toBeTruthy();
    fake.mutateReply = null;
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    });
    expect(await screen.findByText('Agregamos «Soporte» a Ana.')).toBeTruthy();
    expect(fake.calls.map((c) => c.method)).toEqual(['POST', 'POST']);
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
