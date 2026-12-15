// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryTestWrapper } from '@/core/lib/query/testUtils';
import { ToastProvider } from '@/core/components/ui/Toast';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }), usePathname: () => '/setup' }));

import { ExternalCredentialsPage } from '../ExternalCredentialsPage';

/** A stateful fake of the BFF `/api/setup/external-credentials[/openrouter]`. */
type Entry = {
  provider: string;
  label: string;
  configured: boolean;
  last4: string | null;
  validatedAt: string | null;
  updatedAt: string | null;
};
const UNSET: Entry = {
  provider: 'openrouter',
  label: 'OpenRouter',
  configured: false,
  last4: null,
  validatedAt: null,
  updatedAt: null,
};
const SET: Entry = {
  provider: 'openrouter',
  label: 'Clisa',
  configured: true,
  last4: 'wxyz',
  validatedAt: '2026-03-05T15:00:00Z',
  updatedAt: '2026-03-05T15:00:00Z',
};

let entry: Entry;
let calls: { method: string; url: string; body?: string }[];
let putReply: { status: number; body: unknown } | null;
let listStatus: number;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

beforeEach(() => {
  entry = UNSET;
  calls = [];
  putReply = null;
  listStatus = 200;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      calls.push({ method, url, body: init?.body as string | undefined });
      if (method === 'GET') {
        return listStatus === 200 ? json({ credentials: [entry] }) : json({ message: 'boom', code: 'X' }, listStatus);
      }
      if (method === 'PUT') {
        if (putReply) return json(putReply.body, putReply.status);
        const sent = JSON.parse(String(init?.body)) as { secret: string; label?: string };
        entry = { ...SET, label: sent.label ?? 'OpenRouter', last4: sent.secret.slice(-4) };
        return json(entry);
      }
      entry = UNSET;
      return json(entry);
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
  it('explains OpenRouter and says the platform key is used when none is stored', async () => {
    renderPage();
    expect(await screen.findByText('OpenRouter')).toBeTruthy();
    expect(
      screen.getByText(
        'La usa toda la IA de este cliente: VantiOS, resúmenes de chat y el asistente. Si no cargás una, se usa la de Vantegrate.',
      ),
    ).toBeTruthy();
    expect(screen.getByText('Usa la de Vantegrate')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Cargar' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Quitar' })).toBeNull();
  });

  it('shows the last four and the validation date, never anything else about the secret', async () => {
    entry = SET;
    renderPage();
    expect(await screen.findByText(/Configurada · termina en …wxyz · validada el 5\/3\/2026/)).toBeTruthy();
    expect(screen.getByText('Clisa')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Reemplazar' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Quitar' })).toBeTruthy();
  });

  it('loads a credential: password field, never prefilled, sends secret and label, then shows the new state', async () => {
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Cargar' }));
    const dialog = await screen.findByRole('dialog');
    const field = within(dialog).getByLabelText(/Clave/) as HTMLInputElement;
    expect(field.type).toBe('password');
    expect(field.value).toBe('');
    fireEvent.change(field, { target: { value: SECRET } });
    fireEvent.change(within(dialog).getByLabelText(/Nombre/), { target: { value: 'Clisa' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Guardar' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const put = calls.find((c) => c.method === 'PUT')!;
    expect(put.url).toBe('/api/setup/external-credentials/openrouter');
    expect(JSON.parse(put.body!)).toEqual({ secret: SECRET, label: 'Clisa' });
    expect(await screen.findByText(/termina en …1234/)).toBeTruthy();
    expect(document.body.textContent).not.toContain(SECRET);
  });

  it('omits the label when left empty and opens empty again when replacing', async () => {
    entry = SET;
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Reemplazar' }));
    let dialog = await screen.findByRole('dialog');
    expect((within(dialog).getByLabelText(/Clave/) as HTMLInputElement).value).toBe('');
    fireEvent.change(within(dialog).getByLabelText(/Clave/), { target: { value: SECRET } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Guardar' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(JSON.parse(calls.find((c) => c.method === 'PUT')!.body!)).toEqual({ secret: SECRET });
    fireEvent.click(await screen.findByRole('button', { name: 'Reemplazar' }));
    dialog = await screen.findByRole('dialog');
    expect((within(dialog).getByLabelText(/Clave/) as HTMLInputElement).value).toBe('');
  });

  it('does not call the backend with an empty secret', async () => {
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Cargar' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Guardar' }));
    expect(await within(dialog).findByRole('alert')).toBeTruthy();
    expect(calls.some((c) => c.method === 'PUT')).toBe(false);
  });

  it.each([
    [422, 'CREDENTIAL_INVALID', 'OpenRouter rechazó esa clave. Revisala y probá de nuevo.'],
    [503, 'CREDENTIALS_NOT_CONFIGURED', 'Este servidor todavía no puede guardar credenciales. Avisale a Vantegrate.'],
    [400, 'VALIDATION_ERROR', 'La clave no tiene un formato válido.'],
    [502, 'UPSTREAM_ERROR', 'No se pudo verificar la clave con OpenRouter. Intentá de nuevo.'],
    [403, 'FORBIDDEN', 'No tenés permiso para administrar credenciales externas.'],
  ])('maps %i %s to Spanish inside the modal and keeps it open without echoing the key', async (status, code, copy) => {
    putReply = { status, body: { code, message: `english ${SECRET}` } };
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Cargar' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText(/Clave/), { target: { value: SECRET } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Guardar' }));
    expect((await within(dialog).findByRole('alert')).textContent).toBe(copy);
    expect(document.body.textContent).not.toContain(SECRET);
    expect(screen.getByText('Usa la de Vantegrate')).toBeTruthy();
  });

  it('removes after confirming and goes back to the platform key', async () => {
    entry = SET;
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Quitar' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('VantiOS y el resto de la IA vuelven a usar la clave de Vantegrate')).toBeTruthy();
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Quitar' }));
    await waitFor(() => expect(screen.getByText('Usa la de Vantegrate')).toBeTruthy());
    expect(calls.find((c) => c.method === 'DELETE')!.url).toBe('/api/setup/external-credentials/openrouter');
  });

  it('keeps the credential when the removal is cancelled', async () => {
    entry = SET;
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Quitar' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Cancelar' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
    expect(screen.getByText(/termina en …wxyz/)).toBeTruthy();
  });

  it('shows a permission notice on 403 and a retry on other load errors', async () => {
    listStatus = 403;
    renderPage();
    expect((await screen.findByRole('alert')).textContent).toMatch(/No tenés permiso/);
    cleanup();
    listStatus = 500;
    renderPage();
    expect(await screen.findByRole('button', { name: 'Reintentar' })).toBeTruthy();
  });
});
