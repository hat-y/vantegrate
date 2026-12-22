// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ExternalCredentialDto } from '@vantegrate/api-types';
import { QueryTestWrapper } from '@/core/lib/query/testUtils';
import { ToastProvider } from '@/core/components/ui/Toast';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }), usePathname: () => '/setup' }));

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

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

beforeEach(() => {
  entries = [];
  calls = [];
  putReply = null;
  listStatus = 200;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      calls.push({ method, url, body: init?.body as string | undefined });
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
  vi.unstubAllGlobals();
});

function renderPage() {
  return render(
    <QueryTestWrapper>
      <ToastProvider>
        <ExternalCredentialsPage />
      </ToastProvider>
    </QueryTestWrapper>,
  );
}

const SECRET = 'sk-or-v1-abcdefghij1234';

describe('ExternalCredentialsPage', () => {
  it('shows a clean empty state when no credentials are stored and lets the admin add OpenRouter', async () => {
    renderPage();
    expect(await screen.findByText('No hay credenciales cargadas')).toBeTruthy();

    fireEvent.click(screen.getAllByRole('button', { name: 'Nueva credencial' })[0]);
    const dialog = screen.getByRole('dialog');
    const secretInput = within(dialog).getByLabelText('API key de OpenRouter') as HTMLInputElement;
    expect(secretInput.type).toBe('password');
    expect(secretInput.value).toBe('');

    fireEvent.change(secretInput, { target: { value: SECRET } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Validar y guardar' }));

    expect(await screen.findByText('OpenRouter')).toBeTruthy();
    expect(screen.getByText('••••1234')).toBeTruthy();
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
    const keyInput = within(dialog).getByLabelText('Identificador') as HTMLInputElement;
    expect(nameInput.placeholder).toBe('Ej.: ERP de la empresa');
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
    const keyInput = within(dialog).getByLabelText('Identificador') as HTMLInputElement;
    fireEvent.change(nameInput, { target: { value: 'ERP Bravik' } });
    expect(keyInput.value).toBe('erp_bravik');

    fireEvent.change(within(dialog).getByLabelText('Autenticación'), {
      target: { value: 'header' },
    });
    fireEvent.change(within(dialog).getByLabelText('Nombre del header'), {
      target: { value: 'X-API-Key' },
    });
    fireEvent.change(within(dialog).getByLabelText('URL base (opcional)'), {
      target: { value: 'https://api.erp.bravik.com.ar' },
    });
    fireEvent.change(within(dialog).getByLabelText('Valor del header (API key)'), {
      target: { value: 'tok_secret_8c2d' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Guardar credencial' }));

    expect(await screen.findByText('ERP Bravik')).toBeTruthy();
    expect(screen.getByText('Header · X-API-Key')).toBeTruthy();
    expect(screen.getByText('••••8c2d')).toBeTruthy();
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

    fireEvent.click(screen.getByRole('button', { name: 'Reemplazar' }));
    const dialog = screen.getByRole('dialog');
    // Identifier is visible (read-only) inside the replace modal.
    expect((within(dialog).getByLabelText('Identificador') as HTMLInputElement).value).toBe(
      'erp_bravik',
    );
    fireEvent.change(within(dialog).getByLabelText('Valor del header (API key)'), {
      target: { value: 'tok_rotated_9999' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Guardar credencial' }));
    expect(await screen.findByText('••••9999')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Quitar' }));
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
    expect(screen.getAllByText('Se administra desde Integraciones de canales').length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: 'Reemplazar' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Quitar' })).toBeNull();
  });

  it('maps backend error codes to Spanish without echoing the secret', async () => {
    putReply = { status: 422, body: { code: 'CREDENTIAL_INVALID', detail: SECRET } };
    renderPage();
    await screen.findByText('No hay credenciales cargadas');

    fireEvent.click(screen.getAllByRole('button', { name: 'Nueva credencial' })[0]);
    const dialog = screen.getByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('API key de OpenRouter'), {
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
});
