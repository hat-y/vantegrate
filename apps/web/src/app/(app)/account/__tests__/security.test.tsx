// @vitest-environment jsdom
// «Mi perfil»: one's own email and where the account is open, through what a person sees and presses.
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryTestWrapper } from '@/core/lib/query/testUtils';
import { ToastProvider } from '@/core/components/ui/Toast';
import { untilWords, whenWords } from '@/core/account/when';

vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }), redirect: vi.fn() }));
const fetchMe = vi.fn();
vi.mock('@/core/auth/me', () => ({ fetchMe: () => fetchMe() }));
const serverFetch = vi.fn();
vi.mock('@/core/lib/backServerFetch', () => ({ backServerFetch: (path: string) => serverFetch(path) }));
const logout = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('@/core/auth/useLogout', () => ({ useLogout: () => logout }));

import AccountPage from '../page';

type Session = { id: string; device: string | null; address: string | null; startedAt: string; lastSeenAt: string; current: boolean };
const AGO = new Date(Date.now() - 3 * 86_400_000).toISOString();
const SOON = new Date(Date.now() + 86_400_000).toISOString();
const session = (id: string, device: string | null, current = false): Session => ({
  id,
  device,
  address: `10.0.0.${id.length}`,
  startedAt: AGO,
  lastSeenAt: AGO,
  current,
});

let sessions: Session[];
let pending: { newEmail: string; expiresAt: string } | null;
let replies: Record<string, () => Response>;
let sent: { method: string; url: string; body: unknown }[];

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const empty = () => new Response(null, { status: 204 });

beforeEach(() => {
  sessions = [session('s1', 'Chrome en macOS', true), session('s22', 'Safari en iPhone'), session('s333', null)];
  pending = null;
  replies = {};
  sent = [];
  logout.mockClear();
  serverFetch.mockReset();
  serverFetch.mockImplementation(async () => pending);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
      if (method !== 'GET') sent.push({ method, url, body });
      const key = `${method} ${url}`;
      if (replies[key]) return replies[key]!();
      if (key === 'GET /api/account/sessions') return json({ sessions });
      if (key === 'GET /api/account/email-change') return json(pending);
      if (key === 'POST /api/account/email-change') {
        pending = { newEmail: (body as { newEmail: string }).newEmail, expiresAt: SOON };
        return json(pending, 202);
      }
      if (key === 'POST /api/account/email-change/resend') return json(pending, 202);
      if (key === 'DELETE /api/account/email-change') {
        pending = null;
        return empty();
      }
      if (key === 'POST /api/account/sessions/close-others') {
        const closed = sessions.filter((s) => !s.current).length;
        sessions = sessions.filter((s) => s.current);
        return json({ closed });
      }
      if (method === 'DELETE' && url.startsWith('/api/account/sessions/')) {
        sessions = sessions.filter((s) => `/api/account/sessions/${s.id}` !== url);
        return empty();
      }
      throw new Error(`unexpected ${key}`);
    }),
  );
});
afterEach(() => {
  cleanup();
  fetchMe.mockReset();
  vi.unstubAllGlobals();
});

async function open(actingAs: string | null = null) {
  fetchMe.mockResolvedValue({
    kind: 'ok',
    modules: [],
    actingAs: actingAs ? { userDisplayName: actingAs, adminDisplayName: 'Admin' } : null,
    user: { email: 'ana@sapsa.com', displayName: 'Ana Pérez', permissions: [], mustChangePassword: false },
  });
  render(
    <QueryTestWrapper>
      <ToastProvider>{await AccountPage()}</ToastProvider>
    </QueryTestWrapper>,
  );
}
const region = (name: string) => screen.getByRole('region', { name });
const how = () => region('Cómo entrás');
const where = () => region('Dónde está abierta');
const rows = async () => {
  await within(where()).findAllByText('Safari en iPhone');
  return within(within(where()).getByRole('table')).getAllByRole('row').slice(1);
};

async function fillEmail(newEmail: string, password: string) {
  fireEvent.click(within(how()).getByRole('button', { name: 'Cambiar correo' }));
  const dialog = await screen.findByRole('dialog', { name: 'Cambiar correo' });
  fireEvent.change(within(dialog).getByLabelText('Correo nuevo'), { target: { value: newEmail } });
  fireEvent.change(within(dialog).getByLabelText('Tu contraseña'), { target: { value: password } });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Enviar enlace' }));
  return dialog;
}

describe('one’s own email', () => {
  it('says before asking that confirming closes every session', async () => {
    await open();
    fireEvent.click(within(how()).getByRole('button', { name: 'Cambiar correo' }));
    const dialog = await screen.findByRole('dialog', { name: 'Cambiar correo' });
    expect(dialog.textContent).toMatch(/se cierran todas tus sesiones.*ingresar de nuevo/i);
    expect(sent).toEqual([]);
  });

  it('asks with the password and shows the pending change', async () => {
    await open();
    await fillEmail('  nueva@sapsa.com ', 'Secreta-1');
    await within(how()).findByText('nueva@sapsa.com');
    expect(sent).toEqual([
      { method: 'POST', url: '/api/account/email-change', body: { newEmail: 'nueva@sapsa.com', password: 'Secreta-1' } },
    ]);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(how().textContent).toContain(`Falta confirmarlo. El enlace vence ${untilWords(SOON)}.`);
    expect(within(how()).getByText('ana@sapsa.com')).toBeTruthy();
    expect(within(how()).queryByRole('button', { name: 'Cambiar correo' })).toBeNull();
  });

  it.each([
    [401, 'WRONG_CURRENT_PASSWORD', 'La contraseña actual no es correcta.'],
    [409, 'EMAIL_IN_USE', 'Ese correo ya lo usa otra persona de la organización.'],
    [503, 'EMAIL_NOT_SENT', 'No pudimos enviar el correo. Probá de nuevo en unos minutos.'],
  ])('%s %s keeps the window open with a plain message', async (status, code, words) => {
    replies['POST /api/account/email-change'] = () => json({ code, error: words }, status);
    await open();
    const dialog = await fillEmail('nueva@sapsa.com', 'x');
    expect((await within(dialog).findByRole('alert')).textContent).toBe(words);
    expect(screen.getByRole('dialog', { name: 'Cambiar correo' })).toBeTruthy();
    expect(within(how()).queryByText('nueva@sapsa.com')).toBeNull();
  });

  it('leaves the keyboard on what comes next when the button that was used goes away', async () => {
    await open();
    await fillEmail('nueva@sapsa.com', 'Secreta-1');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.activeElement).toBe(within(how()).getByRole('button', { name: 'Enviar de nuevo' }));
    fireEvent.click(within(how()).getByRole('button', { name: 'Cancelar cambio' }));
    const change = await within(how()).findByRole('button', { name: 'Cambiar correo' });
    await waitFor(() => expect(document.activeElement).toBe(change));
  });

  it('does not ask for the current address', async () => {
    await open();
    const dialog = await fillEmail('ANA@sapsa.com', 'x');
    expect(within(dialog).getByRole('alert').textContent).toBe('Ese ya es tu correo actual.');
    expect(sent).toEqual([]);
  });

  it('a pending change from before is there at once, and can be sent again', async () => {
    pending = { newEmail: 'nueva@sapsa.com', expiresAt: SOON };
    await open();
    expect(within(how()).getByText('nueva@sapsa.com')).toBeTruthy();
    fireEvent.click(within(how()).getByRole('button', { name: 'Enviar de nuevo' }));
    await screen.findByText('Le mandamos otro enlace a nueva@sapsa.com');
    await waitFor(() =>
      expect(document.activeElement).toBe(within(how()).getByRole('button', { name: 'Enviar de nuevo' })),
    );
    expect(sent.map((s) => `${s.method} ${s.url}`)).toEqual(['POST /api/account/email-change/resend']);
  });

  it('cancels the change', async () => {
    pending = { newEmail: 'nueva@sapsa.com', expiresAt: SOON };
    await open();
    fireEvent.click(within(how()).getByRole('button', { name: 'Cancelar cambio' }));
    await within(how()).findByRole('button', { name: 'Cambiar correo' });
    expect(within(how()).queryByText('nueva@sapsa.com')).toBeNull();
  });

  it('resending a change that is gone says so and reads again', async () => {
    pending = { newEmail: 'nueva@sapsa.com', expiresAt: SOON };
    await open();
    pending = null;
    replies['POST /api/account/email-change/resend'] = () =>
      json({ code: 'NOT_FOUND', error: 'No hay un cambio de correo pendiente' }, 404);
    fireEvent.click(within(how()).getByRole('button', { name: 'Enviar de nuevo' }));
    await within(how()).findByRole('button', { name: 'Cambiar correo' });
  });
});

describe('the password', () => {
  it('changes in its own window, saying what it closes', async () => {
    await open();
    expect(screen.queryByLabelText('Contraseña actual')).toBeNull();
    fireEvent.click(within(how()).getByRole('button', { name: 'Cambiar contraseña' }));
    const dialog = await screen.findByRole('dialog', { name: 'Cambiar contraseña' });
    expect(within(dialog).getByText('Se cierran tus otras sesiones.')).toBeTruthy();
    expect(within(dialog).getByLabelText('Contraseña actual')).toBeTruthy();
    expect(within(dialog).getByRole('meter')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancelar' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('where the account is open', () => {
  it('lists the current one first and marked, with device, address and last activity', async () => {
    await open();
    const [current, phone, unknown] = await rows();
    expect(current.textContent).toContain('Chrome en macOS');
    expect(within(current).getByText('Esta sesión')).toBeTruthy();
    expect(current.textContent).toContain('Ahora');
    expect(phone.textContent).toContain('10.0.0.3');
    expect(phone.textContent).toContain(whenWords(AGO));
    expect(within(phone).queryByText('Esta sesión')).toBeNull();
    expect(unknown.textContent).toContain('Dispositivo desconocido');
  });

  it('closes one, and the list is read again', async () => {
    await open();
    const [, phone] = await rows();
    fireEvent.click(within(phone).getByRole('button', { name: /^Cerrar la sesión/ }));
    await screen.findByText('Cerramos esa sesión.');
    await waitFor(() => expect(within(where()).queryAllByText('Safari en iPhone')).toHaveLength(0));
    expect(sent.map((s) => `${s.method} ${s.url}`)).toEqual(['DELETE /api/account/sessions/s22']);
    expect(logout).not.toHaveBeenCalled();
  });

  it('closes the others only after confirming', async () => {
    await open();
    await rows();
    fireEvent.click(within(where()).getByRole('button', { name: 'Cerrar todas las demás' }));
    let dialog = await screen.findByRole('dialog', { name: 'Cerrar todas las demás' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancelar' }));
    expect(sent).toEqual([]);
    fireEvent.click(within(where()).getByRole('button', { name: 'Cerrar todas las demás' }));
    dialog = await screen.findByRole('dialog', { name: 'Cerrar todas las demás' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cerrar sesiones' }));
    await screen.findByText('Cerramos 2 sesiones.');
    await waitFor(() => expect(within(where()).queryAllByText('Safari en iPhone')).toHaveLength(0));
    expect(within(where()).queryByRole('button', { name: 'Cerrar todas las demás' })).toBeNull();
  });

  it('says why the others could not be closed', async () => {
    const message = 'No pudimos reconocer esta sesión. Volvé a ingresar para cerrar las demás.';
    replies['POST /api/account/sessions/close-others'] = () => json({ code: 'CONFLICT', error: message }, 409);
    await open();
    await rows();
    fireEvent.click(within(where()).getByRole('button', { name: 'Cerrar todas las demás' }));
    const dialog = await screen.findByRole('dialog', { name: 'Cerrar todas las demás' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cerrar sesiones' }));
    await screen.findByText(message);
    expect(within(where()).getAllByText('Safari en iPhone').length).toBeGreaterThan(0);
  });

  it('closing the current one signs out like the normal sign-out', async () => {
    await open();
    const [current] = await rows();
    fireEvent.click(within(current).getByRole('button', { name: /^Cerrar la sesión/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Cerrar esta sesión' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cerrar sesión' }));
    await waitFor(() => expect(logout).toHaveBeenCalledTimes(1));
    expect(sent).toEqual([]);
  });

  it('offers a retry when it cannot be read', async () => {
    replies['GET /api/account/sessions'] = () => json({ error: 'x' }, 502);
    await open();
    const retry = await within(where()).findByRole('button', { name: 'Reintentar' });
    delete replies['GET /api/account/sessions'];
    fireEvent.click(retry);
    await within(where()).findAllByText('Safari en iPhone');
  });
});

describe('«Ver como»', () => {
  it('offers nothing that would be refused and says why in one line', async () => {
    await open('Ana Pérez');
    expect(within(how()).queryByRole('button')).toBeNull();
    expect(within(how()).getByText(/solo los cambia Ana Pérez/)).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Dónde está abierta' })).toBeNull();
    expect(vi.mocked(fetch)).not.toHaveBeenCalled();
    expect(serverFetch).not.toHaveBeenCalled();
  });
});
