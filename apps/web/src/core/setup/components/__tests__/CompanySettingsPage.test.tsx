// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ToastProvider } from '@/core/components/ui/Toast';
import type { CompanyProfileDto } from '@vantegrate/api-types';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));

import { CompanySettingsPage } from '../CompanySettingsPage';

const BASE_PROFILE: CompanyProfileDto = {
  displayName: 'Bravik',
  slug: 'bravik',
  legalName: 'Bravik S.A.',
  taxId: '30-71234567-8',
  supportEmail: 'soporte@bravik.com.ar',
  website: 'https://bravik.com.ar',
  timezone: 'America/Argentina/Buenos_Aires',
  hasLogo: false,
  logoVersion: undefined,
  logoWidth: undefined,
  logoHeight: undefined,
  logoContentType: undefined,
};

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <CompanySettingsPage />
      </ToastProvider>
    </QueryClientProvider>,
  );
}

const originalCreateObjectURL = URL.createObjectURL;
const originalRevokeObjectURL = URL.revokeObjectURL;

beforeEach(() => {
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    writable: true,
    value: vi.fn(() => 'blob:preview-logo'),
  });
  Object.defineProperty(URL, 'revokeObjectURL', {
    configurable: true,
    writable: true,
    value: vi.fn(),
  });
});

afterEach(() => {
  cleanup();
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    writable: true,
    value: originalCreateObjectURL,
  });
  Object.defineProperty(URL, 'revokeObjectURL', {
    configurable: true,
    writable: true,
    value: originalRevokeObjectURL,
  });
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('CompanySettingsPage (Setup → Empresa → Datos de la empresa)', () => {
  it('suggests tenant-neutral examples in the name placeholders', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify(BASE_PROFILE), { status: 200 })),
    );
    renderPage();

    const display = (await screen.findByLabelText('Nombre visible')) as HTMLInputElement;
    const legal = screen.getByLabelText('Razón social (opcional)') as HTMLInputElement;
    expect(display.placeholder).toBe('Ej.: Mi Empresa');
    expect(legal.placeholder).toBe('Ej.: Mi Empresa S.A.');
  });

  it('loads the stored company profile, previews changes live, and saves via PUT', async () => {
    const updated: CompanyProfileDto = {
      ...BASE_PROFILE,
      displayName: 'Bravik Industrial',
      supportEmail: 'ayuda@bravik.com.ar',
    };
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/setup/settings/company' && (!init?.method || init.method === 'GET')) {
        return new Response(JSON.stringify(BASE_PROFILE), { status: 200 });
      }
      if (url === '/api/setup/settings/company' && init?.method === 'PUT') {
        return new Response(JSON.stringify(updated), { status: 200 });
      }
      return new Response(null, { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);

    renderPage();

    const nameInput = (await screen.findByLabelText('Nombre visible')) as HTMLInputElement;
    expect(nameInput.value).toBe('Bravik');
    expect(screen.getByText('Iniciá sesión en Bravik')).toBeTruthy();
    // Intermediate Empresa crumb is now a real navigable link to /setup#setup-home-empresa.
    expect(screen.getByRole('link', { name: 'Empresa' }).getAttribute('href')).toBe(
      '/setup#setup-home-empresa',
    );

    fireEvent.change(nameInput, { target: { value: 'Bravik Industrial' } });
    expect(screen.getByText('Iniciá sesión en Bravik Industrial')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));

    await waitFor(() => {
      const putCall = fetchMock.mock.calls.find(([, init]) => init?.method === 'PUT');
      expect(putCall).toBeTruthy();
      expect(JSON.parse(String(putCall?.[1]?.body))).toMatchObject({
        displayName: 'Bravik Industrial',
        timezone: 'America/Argentina/Buenos_Aires',
      });
    });
  });

  it('stages a new logo in local preview and only uploads/removes when Guardar cambios is clicked', async () => {
    const withLogo: CompanyProfileDto = {
      ...BASE_PROFILE,
      hasLogo: true,
      logoVersion: '0123456789abcdef',
      logoWidth: 320,
      logoHeight: 80,
      logoContentType: 'image/png',
    };
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/setup/settings/company') {
        return new Response(JSON.stringify(BASE_PROFILE), { status: 200 });
      }
      if (url === '/api/setup/settings/company/logo' && init?.method === 'POST') {
        return new Response(JSON.stringify(withLogo), { status: 200 });
      }
      if (url === '/api/setup/settings/company/logo' && init?.method === 'DELETE') {
        return new Response(JSON.stringify(BASE_PROFILE), { status: 200 });
      }
      return new Response(null, { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);

    renderPage();
    await screen.findByLabelText('Nombre visible');

    const fileInput = screen.getByLabelText('Seleccionar archivo de logo') as HTMLInputElement;
    const file = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'logo.png', {
      type: 'image/png',
    });
    fireEvent.change(fileInput, { target: { files: [file] } });

    // Local preview renders immediately, but no POST is sent yet.
    const previewImg = (await screen.findByAltText('Logo de Bravik')) as HTMLImageElement;
    expect(previewImg.getAttribute('src')).toBe('blob:preview-logo');
    expect(screen.getByText('Nuevo · sin guardar')).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Discarding reverts the preview without hitting the API.
    fireEvent.click(screen.getByRole('button', { name: 'Descartar' }));
    expect(screen.queryByAltText('Logo de Bravik')).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Selecting again and saving performs POST /logo.
    fireEvent.change(fileInput, { target: { files: [file] } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));

    expect(await screen.findByText('Actual: 320×80 px')).toBeTruthy();
    expect(
      fetchMock.mock.calls.some(
        ([url, init]) => url === '/api/setup/settings/company/logo' && init?.method === 'POST',
      ),
    ).toBe(true);

    // Staging removal shows warning badge without calling DELETE until saved.
    fireEvent.click(screen.getByRole('button', { name: 'Quitar logo' }));
    expect(screen.getByText('Se quitará al guardar')).toBeTruthy();
    expect(
      fetchMock.mock.calls.some(
        ([url, init]) => url === '/api/setup/settings/company/logo' && init?.method === 'DELETE',
      ),
    ).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(
          ([url, init]) => url === '/api/setup/settings/company/logo' && init?.method === 'DELETE',
        ),
      ).toBe(true);
    });
    expect(screen.queryByAltText('Logo de Bravik')).toBeNull();
  });

  it('rejects unsupported file types client-side without calling the API', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(BASE_PROFILE), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    renderPage();
    await screen.findByLabelText('Nombre visible');

    const fileInput = screen.getByLabelText('Seleccionar archivo de logo') as HTMLInputElement;
    const svgFile = new File(['<svg/>'], 'bad.svg', { type: 'image/svg+xml' });
    fireEvent.change(fileInput, { target: { files: [svgFile] } });

    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByText('El logo debe estar en formato PNG, JPG o WebP.')).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('shows a permission notice on 403', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ error: 'Forbidden' }), { status: 403 })),
    );
    renderPage();
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByText(/No tenés permiso para editar los datos de la empresa/)).toBeTruthy();
  });
});
