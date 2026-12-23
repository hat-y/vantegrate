// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ExternalCredentialDto } from '@vantegrate/api-types';
import { QueryClientProvider } from '@tanstack/react-query';
import { createTestQueryClient } from '@/core/lib/query/testUtils';
import { ToastProvider } from '@/core/components/ui/Toast';

const PAGE = '/setup/administracion/credenciales-externas';
const nav = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  const state = { url: '' };
  const go = (url: string) => {
    state.url = url;
    listeners.forEach((notify) => notify());
  };
  const subscribe = (notify: () => void) => {
    listeners.add(notify);
    return () => listeners.delete(notify);
  };
  return { state, go, subscribe };
});

vi.mock('next/navigation', async () => {
  const { useSyncExternalStore } = await import('react');
  return {
    useRouter: () => ({ push: nav.go, replace: nav.go }),
    usePathname: () => PAGE,
    useSearchParams: () =>
      new URL(useSyncExternalStore(nav.subscribe, () => nav.state.url), 'http://test').searchParams,
  };
});
vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a
      {...rest}
      href={href}
      onClick={(event) => {
        event.preventDefault();
        nav.go(href);
      }}
    >
      {children}
    </a>
  ),
}));

import { ExternalCredentialsPage } from '../ExternalCredentialsPage';

const OPENROUTER_ENTRY: ExternalCredentialDto = {
  provider: 'openrouter',
  label: 'OpenRouter',
  configured: true,
  authType: 'bearer',
  headerName: undefined,
  username: undefined,
  baseUrl: 'https://openrouter.ai/api/v1',
  last4: 'wxyz',
  validatedAt: '2026-03-05T15:00:00Z',
  updatedAt: '2026-03-05T15:00:00Z',
};

const ERP_ENTRY: ExternalCredentialDto = {
  provider: 'erp_bravik',
  label: 'ERP Bravik',
  configured: true,
  authType: 'header',
  headerName: 'X-API-Key',
  username: undefined,
  baseUrl: 'https://api.erp.bravik.com.ar',
  last4: '8c2d',
  validatedAt: undefined,
  updatedAt: '2026-03-10T15:00:00Z',
};

let entries: ExternalCredentialDto[];
let calls: { method: string; url: string; body?: string }[];
let putReply: { status: number; body: unknown } | null;
let listStatus: number;
let mailboxes: { id: string; key: string; name: string; purpose: string; imap: { enabled: boolean; credential: string } }[];
let mailStatus: number;
let client: ReturnType<typeof createTestQueryClient>;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

beforeEach(() => {
  entries = [];
  calls = [];
  putReply = null;
  listStatus = 200;
  mailboxes = [];
  mailStatus = 200;
  nav.state.url = PAGE;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      calls.push({ method, url, body: init?.body as string | undefined });
      if (url === '/api/setup/email-mailboxes') {
        return mailStatus === 200 ? json({ mailboxes }) : json({ code: 'FORBIDDEN' }, mailStatus);
      }
      if (method === 'GET') {
        return listStatus === 200
          ? json({ credentials: entries })
          : json({ message: 'boom', code: 'X' }, listStatus);
      }
      if (method === 'PUT') {
        if (putReply) return json(putReply.body, putReply.status);
        const provider = decodeURIComponent(url.split('/').pop() ?? '');
        const sent = JSON.parse(String(init?.body)) as {
          secret: string;
          label?: string;
          authType?: string;
          headerName?: string;
          username?: string;
          baseUrl?: string;
        };
        const saved: ExternalCredentialDto = {
          provider,
          label: sent.label ?? (provider === 'openrouter' ? 'OpenRouter' : provider),
          configured: true,
          authType: provider === 'openrouter' ? 'bearer' : (sent.authType ?? 'bearer'),
          headerName: sent.headerName,
          username: sent.username,
          baseUrl: provider === 'openrouter' ? 'https://openrouter.ai/api/v1' : sent.baseUrl,
          last4: sent.secret.slice(-4),
          validatedAt: provider === 'openrouter' ? '2026-03-05T15:00:00Z' : undefined,
          updatedAt: '2026-03-10T15:00:00Z',
        };
        entries = [...entries.filter((e) => e.provider !== provider), saved];
        return json(saved);
      }
      const provider = decodeURIComponent(url.split('/').pop() ?? '');
      entries = entries.filter((e) => e.provider !== provider);
      return json({
        provider,
        label: provider,
        configured: false,
        authType: 'bearer',
      });
    }),
  );
});

afterEach(() => {
  cleanup();
  // The lists keep their filters in the address bar, which jsdom shares between tests.
  window.history.replaceState(null, '', '/');
  vi.unstubAllGlobals();
});

function renderPage(url = PAGE) {
  nav.state.url = url;
  client = createTestQueryClient();
  return render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <ExternalCredentialsPage />
      </ToastProvider>
    </QueryClientProvider>,
  );
}

const detailOf = (provider: string) => `${PAGE}?credencial=${provider}`;
const menuAction = (label: string, action: string) => {
  fireEvent.click(screen.getByRole('button', { name: `Acciones de «${label}»` }));
  fireEvent.click(screen.getByRole('menuitem', { name: action }));
};

const BASIC_ENTRY: ExternalCredentialDto = {
  provider: 'correo_compras',
  label: 'Correo de compras',
  configured: true,
  authType: 'basic',
  username: 'compras@example.test',
  last4: 'zz11',
  updatedAt: '2026-03-10T15:00:00Z',
};

const META_ENTRY: ExternalCredentialDto = {
  provider: 'meta_cloud_app_secret',
  label: 'Meta WhatsApp: secreto de la app',
  configured: true,
  authType: 'bearer',
  last4: 'abcd',
  updatedAt: '2026-03-10T15:00:00Z',
};

const SECRET = 'sk-or-v1-abcdefghij1234';

describe('ExternalCredentialsPage', () => {
  it('shows a clean empty state when no credentials are stored and lets the admin add OpenRouter', async () => {
    renderPage();
    expect(await screen.findByText('No hay credenciales cargadas')).toBeTruthy();

    fireEvent.click(screen.getAllByRole('button', { name: 'Nueva credencial' })[0]);
    const dialog = screen.getByRole('dialog');
    const secretInput = within(dialog).getByLabelText('Clave de OpenRouter') as HTMLInputElement;
    expect(secretInput.type).toBe('password');
    expect(secretInput.value).toBe('');

    fireEvent.change(secretInput, { target: { value: SECRET } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Validar y guardar' }));

    expect(await screen.findByRole('link', { name: 'OpenRouter' })).toBeTruthy();
    expect(screen.queryByText(SECRET)).toBeNull();
    const put = calls.find((c) => c.method === 'PUT');
    expect(put?.url).toBe('/api/setup/external-credentials/openrouter');
  });

  it('suggests tenant-neutral examples in the custom credential placeholders', async () => {
    entries = [OPENROUTER_ENTRY];
    renderPage();

    expect(await screen.findByText('OpenRouter')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Nueva credencial' }));
    const dialog = screen.getByRole('dialog');

    const nameInput = within(dialog).getByLabelText('Nombre') as HTMLInputElement;
    const keyInput = within(dialog).getByLabelText('Nombre interno') as HTMLInputElement;
    expect(nameInput.placeholder).toBe('Sistema de gestión');
    expect(keyInput.placeholder).toBe('erp_empresa');
  });

  it('creates a custom external credential with auto-generated identifier and custom header auth', async () => {
    entries = [OPENROUTER_ENTRY];
    renderPage();

    expect(await screen.findByText('OpenRouter')).toBeTruthy();
    // Redundant technical identifier is not shown in the main list.
    expect(screen.queryByText('openrouter')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Nueva credencial' }));
    const dialog = screen.getByRole('dialog');

    // Because OpenRouter is already configured, the modal defaults to custom service.
    const nameInput = within(dialog).getByLabelText('Nombre') as HTMLInputElement;
    const keyInput = within(dialog).getByLabelText('Nombre interno') as HTMLInputElement;
    fireEvent.change(nameInput, { target: { value: 'ERP Bravik' } });
    expect(keyInput.value).toBe('erp_bravik');

    fireEvent.change(within(dialog).getByLabelText('Cómo se conecta'), {
      target: { value: 'header' },
    });
    fireEvent.change(within(dialog).getByLabelText('Nombre del encabezado'), {
      target: { value: 'X-API-Key' },
    });
    fireEvent.change(within(dialog).getByLabelText('Dirección del servicio (opcional)'), {
      target: { value: 'https://api.erp.bravik.com.ar' },
    });
    fireEvent.change(within(dialog).getByLabelText('Clave secreta'), {
      target: { value: 'tok_secret_8c2d' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Guardar credencial' }));

    expect(await screen.findByText('ERP Bravik')).toBeTruthy();
    expect(screen.getByText('Clave en un encabezado')).toBeTruthy();
    const put = calls.find((c) => c.method === 'PUT');
    expect(put?.url).toBe('/api/setup/external-credentials/erp_bravik');
    expect(JSON.parse(put?.body ?? '{}')).toEqual({
      secret: 'tok_secret_8c2d',
      label: 'ERP Bravik',
      authType: 'header',
      headerName: 'X-API-Key',
      baseUrl: 'https://api.erp.bravik.com.ar',
    });
  });

  it('replaces an existing credential and removes it after confirmation', async () => {
    entries = [ERP_ENTRY];
    renderPage();
    expect(await screen.findByText('ERP Bravik')).toBeTruthy();

    menuAction('ERP Bravik', 'Editar');
    const dialog = screen.getByRole('dialog');
    // Identifier is visible (read-only) inside the replace modal.
    expect((within(dialog).getByLabelText('Nombre interno') as HTMLInputElement).value).toBe(
      'erp_bravik',
    );
    fireEvent.change(within(dialog).getByLabelText('Clave secreta'), {
      target: { value: 'tok_rotated_9999' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Guardar credencial' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(calls.find((c) => c.method === 'PUT')?.body).toContain('tok_rotated_9999');

    menuAction('ERP Bravik', 'Quitar');
    const confirm = await screen.findByRole('dialog');
    fireEvent.click(within(confirm).getByRole('button', { name: 'Quitar' }));
    expect(await screen.findByText('No hay credenciales cargadas')).toBeTruthy();
    expect(calls.some((c) => c.method === 'DELETE' && c.url.endsWith('/erp_bravik'))).toBe(true);
  });

  it('shows the Meta channel credentials as managed from the channel, without replace or remove', async () => {
    entries = [
      {
        provider: 'meta_cloud_app_secret',
        label: 'Meta WhatsApp: secreto de la app',
        configured: true,
        authType: 'bearer',
        last4: 'abcd',
        updatedAt: '2026-03-10T15:00:00Z',
      },
    ];
    renderPage();
    expect(await screen.findByText('Meta WhatsApp: secreto de la app')).toBeTruthy();
    expect(screen.getByText('La maneja el canal')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Acciones de/ })).toBeNull();
  });

  it('maps backend error codes to Spanish without echoing the secret', async () => {
    putReply = { status: 422, body: { code: 'CREDENTIAL_INVALID', detail: SECRET } };
    renderPage();
    await screen.findByText('No hay credenciales cargadas');

    fireEvent.click(screen.getAllByRole('button', { name: 'Nueva credencial' })[0]);
    const dialog = screen.getByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Clave de OpenRouter'), {
      target: { value: SECRET },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Validar y guardar' }));

    await waitFor(() => {
      const alert = within(dialog).getByRole('alert');
      expect(alert.textContent).toContain('OpenRouter rechazó esa clave');
      expect(alert.textContent).not.toContain(SECRET);
    });
  });

  it('shows a permission notice on 403 and retry on load errors', async () => {
    listStatus = 403;
    renderPage();
    expect((await screen.findByRole('alert')).textContent).toContain('No tenés permiso');
    cleanup();

    listStatus = 500;
    renderPage();
    expect((await screen.findByRole('alert')).textContent).toContain(
      'No se pudieron cargar las credenciales',
    );
    expect(screen.getByRole('button', { name: 'Reintentar' })).toBeTruthy();
  });

  it('does not save an incomplete form and sends the user name of a basic credential', async () => {
    entries = [OPENROUTER_ENTRY];
    renderPage();
    await screen.findByText('OpenRouter');
    fireEvent.click(screen.getByRole('button', { name: 'Nueva credencial' }));
    const dialog = screen.getByRole('dialog');
    const field = (label: string) => within(dialog).getByLabelText(label) as HTMLInputElement;
    const change = (label: string, value: string) => fireEvent.change(field(label), { target: { value } });
    const save = () => fireEvent.click(within(dialog).getByRole('button', { name: 'Guardar credencial' }));
    const refused = (text: string) => expect(within(dialog).getByRole('alert').textContent).toContain(text);

    change('Nombre', 'Compras');
    change('Cómo se conecta', 'basic');
    save();
    refused('Pegá la clave');
    change('Contraseña', 'clave-de-prueba');
    save();
    refused('usuario');
    change('Usuario', 'compras@example.test');
    change('Dirección del servicio (opcional)', 'api.example.test');
    save();
    refused('https://');
    expect(calls.some((c) => c.method === 'PUT')).toBe(false);

    change('Dirección del servicio (opcional)', '');
    save();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(JSON.parse(calls.find((c) => c.method === 'PUT')?.body ?? '{}')).toEqual({
      secret: 'clave-de-prueba',
      label: 'Compras',
      authType: 'basic',
      username: 'compras@example.test',
    });
  });

  it('keeps the credential when the removal is cancelled', async () => {
    entries = [ERP_ENTRY];
    renderPage();
    await screen.findByText('ERP Bravik');
    menuAction('ERP Bravik', 'Quitar');
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Cancelar' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
    expect(screen.getByText('ERP Bravik')).toBeTruthy();
  });

  it('lists name, type, who uses it and state, filtered by search and state with the count', async () => {
    entries = [BASIC_ENTRY, ERP_ENTRY, META_ENTRY, OPENROUTER_ENTRY];
    mailboxes = [{ id: 'm1', key: 'compras', name: 'Compras', purpose: 'arconte', imap: { enabled: true, credential: 'correo_compras' } }];
    renderPage();
    expect(await screen.findByText('4 de 4 credenciales')).toBeTruthy();
    for (const text of ['Usuario y contraseña', 'Correo · Compras', 'VantiOS', 'Canales de chat', 'Comprobada']) {
      expect(screen.getAllByText(text).length).toBeGreaterThan(0);
    }

    fireEvent.change(screen.getByRole('searchbox', { name: 'Buscar' }), { target: { value: 'compr' } });
    expect(screen.getByText('1 de 4 credenciales')).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'ERP Bravik' })).toBeNull();

    fireEvent.change(screen.getByRole('searchbox', { name: 'Buscar' }), { target: { value: '' } });
    fireEvent.change(screen.getByLabelText('Estado'), { target: { value: 'ok' } });
    expect(screen.getByText('1 de 4 credenciales')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'OpenRouter' })).toBeTruthy();

    fireEvent.change(screen.getByRole('searchbox', { name: 'Buscar' }), { target: { value: 'nada' } });
    expect(screen.getByText('No hay credenciales con ese filtro')).toBeTruthy();
  });

  it('opens a credential from the list in its own URL, with what the API returns about it', async () => {
    entries = [ERP_ENTRY];
    renderPage();
    fireEvent.click(await screen.findByRole('link', { name: 'ERP Bravik' }));
    expect(nav.state.url).toBe(detailOf('erp_bravik'));
    cleanup();

    renderPage(detailOf('erp_bravik'));
    expect(await screen.findByRole('heading', { level: 2, name: 'ERP Bravik' })).toBeTruthy();
    for (const text of [
      'Sin comprobar',
      '•••••••• 8c2d',
      'https://api.erp.bravik.com.ar',
      'Encabezado X-API-Key',
      'erp_bravik',
      '10 de marzo de 2026',
    ]) {
      expect(screen.getAllByText(text).length).toBeGreaterThan(0);
    }
    expect(screen.queryByText('Quién la usa')).toBeNull();
    expect(screen.queryByRole('button', { name: /probar/i })).toBeNull();
    expect(screen.getByRole('link', { name: 'Credenciales externas' }).getAttribute('href')).toBe(PAGE);

    fireEvent.click(screen.getByRole('button', { name: 'Editar credencial' }));
    const dialog = screen.getByRole('dialog');
    expect(dialog.textContent).toContain('hay que escribir la clave otra vez');
    expect((within(dialog).getByLabelText('Clave secreta') as HTMLInputElement).value).toBe('');
  });

  it('removes a credential from its page and returns to the list', async () => {
    entries = [ERP_ENTRY];
    renderPage(detailOf('erp_bravik'));
    fireEvent.click(await screen.findByRole('button', { name: 'Quitar' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Quitar' }));
    expect(await screen.findByText('No hay credenciales cargadas')).toBeTruthy();
    expect(nav.state.url).toBe(PAGE);
  });

  it('shows a channel credential read only and says where it is managed', async () => {
    entries = [META_ENTRY];
    renderPage(detailOf('meta_cloud_app_secret'));
    expect(await screen.findByText('La maneja la conexión del canal')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /editar|quitar|probar/i })).toBeNull();
  });

  it('links the mailboxes that use a credential and says nothing when they cannot be read', async () => {
    entries = [BASIC_ENTRY];
    mailboxes = [{ id: 'm1', key: 'compras', name: 'Compras', purpose: 'arconte', imap: { enabled: true, credential: 'correo_compras' } }];
    renderPage(detailOf('correo_compras'));
    const link = await screen.findByRole('link', { name: /Compras\s*Casilla que entra a Arconte/ });
    expect(link.getAttribute('href')).toBe('/setup/administracion/correo?casilla=compras');
    cleanup();

    // A mailbox that no longer reads with it does not lose anything.
    mailboxes = [{ id: 'm1', key: 'compras', name: 'Compras', purpose: 'arconte', imap: { enabled: false, credential: 'correo_compras' } }];
    renderPage(detailOf('correo_compras'));
    expect(await screen.findByRole('heading', { level: 2, name: 'Correo de compras' })).toBeTruthy();
    expect(screen.queryByText('Quién la usa')).toBeNull();
    cleanup();

    mailStatus = 403;
    renderPage(detailOf('correo_compras'));
    expect(await screen.findByRole('heading', { level: 2, name: 'Correo de compras' })).toBeTruthy();
    expect(screen.queryByText('Quién la usa')).toBeNull();
  });

  it('says so when the URL names a credential that is not stored', async () => {
    entries = [ERP_ENTRY];
    renderPage(detailOf('otra'));
    expect((await screen.findByRole('alert')).textContent).toContain('No encontramos esa credencial');
  });

  it('refuses a new credential under a name in use instead of replacing its key', async () => {
    entries = [ERP_ENTRY, OPENROUTER_ENTRY];
    renderPage();
    await screen.findByText('2 de 2 credenciales');
    fireEvent.click(await screen.findByRole('button', { name: 'Nueva credencial' }));
    const dialog = within(screen.getByRole('dialog'));
    fireEvent.change(dialog.getByLabelText('Nombre'), { target: { value: 'ERP Bravik' } });
    fireEvent.change(dialog.getByLabelText('Clave secreta'), { target: { value: 'otra-clave' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Guardar credencial' }));
    expect((await dialog.findByRole('alert')).textContent).toContain('Ya hay una credencial con ese nombre interno');

    fireEvent.change(dialog.getByLabelText('Servicio'), { target: { value: 'openrouter' } });
    fireEvent.change(dialog.getByLabelText('Clave de OpenRouter'), { target: { value: 'otra-clave' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Validar y guardar' }));
    expect((await dialog.findByRole('alert')).textContent).toContain('Ya hay una clave de OpenRouter');
    expect(calls.filter((c) => c.method === 'PUT')).toEqual([]);
  });

  it('keeps the secret out of the screen, the URL and the query cache, and sends it only to save', async () => {
    const outside = [
      ...(['log', 'info', 'warn', 'error', 'debug'] as const).map((level) => vi.spyOn(console, level)),
      vi.spyOn(Storage.prototype, 'setItem'),
      vi.spyOn(window.history, 'pushState'),
      vi.spyOn(window.history, 'replaceState'),
    ];
    entries = [ERP_ENTRY];
    renderPage(detailOf('erp_bravik'));
    const open = async () => {
      fireEvent.click(await screen.findByRole('button', { name: 'Editar credencial' }));
      return within(screen.getByRole('dialog')).getByLabelText('Clave secreta') as HTMLInputElement;
    };

    const typed = await open();
    fireEvent.change(typed, { target: { value: 'clave-descartada' } });
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancelar' }));
    const again = await open();
    expect(again.value).toBe('');

    fireEvent.change(again, { target: { value: 'clave-de-prueba-7q' } });
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Guardar credencial' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    expect(document.body.innerHTML).not.toContain('clave-de-prueba-7q');
    expect(nav.state.url).not.toContain('clave-de-prueba');
    const cached = JSON.stringify([
      client.getQueryCache().getAll().map((q) => [q.queryKey, q.state.data]),
      client.getMutationCache().getAll().map((m) => m.state.variables),
    ]);
    expect(cached).not.toContain('clave-de-prueba-7q');
    const carrying = calls.filter((c) => `${c.url}${c.body ?? ''}`.includes('clave-de-prueba-7q'));
    expect(carrying.map((c) => c.method)).toEqual(['PUT']);
    expect(outside.flatMap((spy) => spy.mock.calls.flat()).map(String).join(' ')).not.toContain('clave-de-prueba-7q');
    vi.restoreAllMocks();
    expect((await open()).value).toBe('');
  });
});
