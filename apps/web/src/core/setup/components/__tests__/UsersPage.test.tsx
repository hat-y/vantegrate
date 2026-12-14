// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryTestWrapper } from '@/core/lib/query/testUtils';
import { ToastProvider } from '@/core/components/ui/Toast';
import { UsersPage } from '../UsersPage';

/**
 * The network boundary is a small stateful fake of the BFF (`/api/setup/users...`,
 * `/api/setup/permission-sets`): it keeps the users it created and refuses what the backend
 * refuses, so the page is tested through what an admin sees.
 */
type Fake = {
  users: { id: string; email: string; displayName: string; isActive: boolean; createdAt: string }[];
  invites: unknown[];
  links: string[];
  renames: { id: string; displayName: string }[];
  renameReply: null | { status: number; body: unknown };
  inviteReply: null | { status: number; body: unknown };
  linkReply: null | { status: number; body: unknown };
};
let fake: Fake;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const problem = (status: number, code: string, message: string) => json({ code, message }, status);

beforeEach(() => {
  fake = {
    users: [
      { id: 'u1', email: 'ana@acme.test', displayName: 'Ana', isActive: true, createdAt: '2026-01-01T00:00:00Z' },
      { id: 'u2', email: 'baja@acme.test', displayName: 'Baja', isActive: false, createdAt: '2026-01-01T00:00:00Z' },
    ],
    invites: [],
    links: [],
    renames: [],
    renameReply: null,
    inviteReply: null,
    linkReply: null,
  };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/setup/permission-sets') {
        return json([
          { key: 'ventas', label: 'Ventas', grants: [] },
          { key: 'soporte', label: 'Soporte', grants: [] },
        ]);
      }
      if (url === '/api/setup/users' && init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as { email: string; name: string };
        fake.invites.push(body);
        if (fake.inviteReply) return json(fake.inviteReply.body, fake.inviteReply.status);
        fake.users.push({
          id: 'u3',
          email: body.email,
          displayName: body.name,
          isActive: true,
          createdAt: '2026-01-02T00:00:00Z',
        });
        return json({ id: 'u3', email: body.email, displayName: body.name, permissionSetKeys: [], expiresAt: 'x' }, 201);
      }
      if (url === '/api/setup/users') return json({ users: fake.users });
      const rename = /^\/api\/setup\/users\/([^/]+)\/display-name$/.exec(url);
      if (rename && init?.method === 'PUT') {
        const { displayName } = JSON.parse(String(init.body)) as { displayName: string };
        fake.renames.push({ id: rename[1], displayName });
        if (fake.renameReply) return json(fake.renameReply.body, fake.renameReply.status);
        const target = fake.users.find((u) => u.id === rename[1]);
        if (target) target.displayName = displayName;
        return json({ displayName });
      }
      const link = /^\/api\/setup\/users\/([^/]+)\/password-link$/.exec(url);
      if (link && init?.method === 'POST') {
        fake.links.push(link[1]);
        if (fake.linkReply) return json(fake.linkReply.body, fake.linkReply.status);
        return json({ purpose: 'reset', expiresAt: 'x' }, 202);
      }
      throw new Error(`unexpected fetch ${url}`);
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

describe('Setup › Usuarios: Enviar enlace', () => {
  it('asks for confirmation (with a description) and then sends the link', async () => {
    renderPage();
    await screen.findByText('ana@acme.test');
    fireEvent.click(screen.getByRole('button', { name: 'Enviar enlace a ana@acme.test' }));

    const confirm = await screen.findByRole('dialog', { name: 'Enviar enlace' });
    expect(confirm.getAttribute('aria-describedby')).toBeTruthy();
    expect(fake.links).toEqual([]);
    fireEvent.click(within(confirm).getByRole('button', { name: 'Enviar enlace' }));

    expect(await screen.findByText('Le enviamos el enlace de recuperación a ana@acme.test')).toBeTruthy();
    expect(fake.links).toEqual(['u1']);
  });

  it('an invitation resend says invitation', async () => {
    fake.linkReply = { status: 202, body: { purpose: 'invite', expiresAt: 'x' } };
    renderPage();
    await screen.findByText('ana@acme.test');
    fireEvent.click(screen.getByRole('button', { name: 'Enviar enlace a ana@acme.test' }));
    const confirm = await screen.findByRole('dialog', { name: 'Enviar enlace' });
    fireEvent.click(within(confirm).getByRole('button', { name: 'Enviar enlace' }));
    expect(await screen.findByText('Le enviamos la invitación a ana@acme.test')).toBeTruthy();
  });

  it('cancelling the confirmation sends nothing', async () => {
    renderPage();
    await screen.findByText('ana@acme.test');
    fireEvent.click(screen.getByRole('button', { name: 'Enviar enlace a ana@acme.test' }));
    const confirm = await screen.findByRole('dialog', { name: 'Enviar enlace' });
    fireEvent.click(within(confirm).getByRole('button', { name: 'Cancelar' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(fake.links).toEqual([]);
  });

  it('503 EMAIL_NOT_SENT shows an error toast, not the success one', async () => {
    fake.linkReply = { status: 503, body: { code: 'EMAIL_NOT_SENT', message: 'x' } };
    renderPage();
    await screen.findByText('ana@acme.test');
    fireEvent.click(screen.getByRole('button', { name: 'Enviar enlace a ana@acme.test' }));
    const confirm = await screen.findByRole('dialog', { name: 'Enviar enlace' });
    fireEvent.click(within(confirm).getByRole('button', { name: 'Enviar enlace' }));
    expect(await screen.findByText('No pudimos enviar el correo. Probá de nuevo en unos minutos.')).toBeTruthy();
    expect(screen.queryByText(/Le enviamos/)).toBeNull();
  });

  it('an inactive user cannot be sent a link from the list', async () => {
    renderPage();
    await screen.findByText('baja@acme.test');
    const button = screen.getByRole('button', { name: 'Enviar enlace a baja@acme.test' }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
  });

  it('a 403 from the list shows the permission notice', async () => {
    (fetch as unknown as ReturnType<typeof vi.fn>).mockImplementationOnce(async () =>
      problem(403, 'FORBIDDEN', 'forbidden'),
    );
    renderPage();
    expect((await screen.findByRole('alert')).textContent).toContain('No tenés permiso');
  });
});

describe('Setup › Usuarios: Editar nombre', () => {
  async function openRename(email: string) {
    renderPage();
    await screen.findByText(email);
    fireEvent.click(screen.getByRole('button', { name: `Editar nombre de ${email}` }));
    return await screen.findByRole('dialog', { name: 'Editar nombre' });
  }

  it('opens a described dialog with the current name, saves the trimmed name and lists it', async () => {
    const dialog = await openRename('ana@acme.test');
    expect(dialog.getAttribute('aria-describedby')).toBeTruthy();
    const input = within(dialog).getByLabelText('Nombre') as HTMLInputElement;
    expect(input.value).toBe('Ana');
    fireEvent.change(input, { target: { value: '  Ana María  ' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Guardar nombre' }));

    expect(await screen.findByText('Guardamos el nombre de ana@acme.test: Ana María')).toBeTruthy();
    expect(fake.renames).toEqual([{ id: 'u1', displayName: 'Ana María' }]);
    expect(screen.queryByRole('dialog', { name: 'Editar nombre' })).toBeNull();
    expect(await screen.findByText('Ana María')).toBeTruthy();
  });

  it('an empty or over-long name is refused in the dialog and never sent', async () => {
    const dialog = await openRename('ana@acme.test');
    for (const bad of ['   ', 'x'.repeat(121), 'a\u0007b']) {
      fireEvent.change(within(dialog).getByLabelText('Nombre'), { target: { value: bad } });
      fireEvent.click(within(dialog).getByRole('button', { name: 'Guardar nombre' }));
      expect(await within(dialog).findByRole('alert')).toBeTruthy();
    }
    expect(fake.renames).toEqual([]);
    expect(screen.getByRole('dialog', { name: 'Editar nombre' })).toBeTruthy();
  });

  it('a 404 keeps the dialog open and says the user no longer exists', async () => {
    fake.renameReply = { status: 404, body: { code: 'USER_NOT_FOUND', message: 'gone' } };
    const dialog = await openRename('ana@acme.test');
    fireEvent.change(within(dialog).getByLabelText('Nombre'), { target: { value: 'Nueva' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Guardar nombre' }));
    expect(await within(dialog).findByText('El usuario ya no existe.')).toBeTruthy();
    expect(screen.getByRole('dialog', { name: 'Editar nombre' })).toBeTruthy();
  });
});
