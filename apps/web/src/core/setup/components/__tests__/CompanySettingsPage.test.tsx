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

const URL_COMPANY = '/api/setup/settings/company';
const URL_CURRENCY = '/api/setup/settings/currency';

/** Both parts of the page over one fake: each keeps its own route. */
function fakeApi(over: { company?: number; currency?: number; profile?: CompanyProfileDto } = {}) {
  const mock = vi.fn(async (url: string, init?: RequestInit) => {
    const status = url === URL_CURRENCY ? (over.currency ?? 200) : (over.company ?? 200);
    if (status !== 200) return new Response(JSON.stringify({ error: 'Forbidden' }), { status });
    if (url === URL_CURRENCY) {
      const currency = init?.method === 'PUT' ? JSON.parse(String(init.body)).currency : 'ARS';
      return new Response(JSON.stringify({ currency }), { status: 200 });
    }
    return new Response(JSON.stringify(over.profile ?? BASE_PROFILE), { status: 200 });
  });
  vi.stubGlobal('fetch', mock);
  return mock;
}

const writesOf = (mock: ReturnType<typeof fakeApi>) =>
  mock.mock.calls.filter(([, init]) => init?.method && init.method !== 'GET');

/** Opens the window of a row and returns it. */
async function openRow(row: RegExp) {
  fireEvent.click(await screen.findByRole('button', { name: row }));
  return screen.getByRole('dialog');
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

    await openRow(/^Nombre visible/);
    const display = screen.getByLabelText('Nombre visible') as HTMLInputElement;
    expect(display.placeholder).toBe('Ej.: Mi Empresa');
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
    await openRow(/^Razón social/);
    const legal = screen.getByLabelText('Razón social (opcional)') as HTMLInputElement;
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

    expect(await screen.findByText('Iniciá sesión en Bravik')).toBeTruthy();
    await openRow(/^Nombre visible/);
    const nameInput = screen.getByLabelText('Nombre visible') as HTMLInputElement;
    expect(nameInput.value).toBe('Bravik');
    // The way back opens the Empresa area of the list.
    expect(screen.getByRole('link', { name: 'Empresa' }).getAttribute('href')).toBe(
      '/setup#empresa',
    );

    fireEvent.change(nameInput, { target: { value: 'Bravik Industrial' } });
    expect(screen.getByText('Iniciá sesión en Bravik Industrial')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));

    await waitFor(() => {
      const putCall = fetchMock.mock.calls.find(([, init]) => init?.method === 'PUT');
      expect(putCall).toBeTruthy();
      expect(JSON.parse(String(putCall?.[1]?.body))).toMatchObject({
        displayName: 'Bravik Industrial',
        timezone: 'America/Argentina/Buenos_Aires',
      });
    });
  });

  it('stages a new logo in local preview and only uploads/removes when Guardar is clicked', async () => {
    const withLogo: CompanyProfileDto = {
      ...BASE_PROFILE,
      hasLogo: true,
      logoVersion: '0123456789abcdef',
      logoWidth: 320,
      logoHeight: 80,
      logoContentType: 'image/png',
    };
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url === URL_CURRENCY) {
        return new Response(JSON.stringify({ currency: 'ARS' }), { status: 200 });
      }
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
    const writes = () => writesOf(fetchMock as ReturnType<typeof fakeApi>);
    const file = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'logo.png', {
      type: 'image/png',
    });
    const pick = () =>
      fireEvent.change(screen.getByLabelText('Seleccionar archivo de logo'), { target: { files: [file] } });

    await openRow(/^Logo/);
    pick();
    // Local preview renders immediately, but no POST is sent yet.
    const previewImg = (await screen.findByAltText('Logo de Bravik')) as HTMLImageElement;
    expect(previewImg.getAttribute('src')).toBe('blob:preview-logo');
    expect(screen.getByText('Nuevo · sin guardar')).toBeTruthy();
    expect(writes()).toEqual([]);

    // Discarding reverts the preview without hitting the API.
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
    fireEvent.click(screen.getByRole('button', { name: 'Descartar' }));
    expect(screen.queryByAltText('Logo de Bravik')).toBeNull();
    expect(writes()).toEqual([]);

    // Selecting again and saving performs POST /logo, and nothing else.
    await openRow(/^Logo/);
    pick();
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(writes().map(([url, init]) => [url, init?.method])).toEqual([
      ['/api/setup/settings/company/logo', 'POST'],
    ]);

    // Staging removal shows warning badge without calling DELETE until saved.
    await openRow(/^Logo/);
    expect(screen.getByText('Actual: 320×80 px')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Quitar logo' }));
    expect(screen.getByText('Se quitará al guardar')).toBeTruthy();
    expect(writes()).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
    await waitFor(() => expect(writes()).toHaveLength(2));
    expect(writes()[1][1]?.method).toBe('DELETE');
    await waitFor(() => expect(screen.queryByAltText('Logo de Bravik')).toBeNull());
  });

  it('rejects unsupported file types client-side without calling the API', async () => {
    const fetchMock = fakeApi();

    renderPage();
    await openRow(/^Logo/);

    const fileInput = screen.getByLabelText('Seleccionar archivo de logo') as HTMLInputElement;
    const svgFile = new File(['<svg/>'], 'bad.svg', { type: 'image/svg+xml' });
    fireEvent.change(fileInput, { target: { files: [svgFile] } });

    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByText('El logo debe estar en formato PNG, JPG o WebP.')).toBeTruthy();
    expect(writesOf(fetchMock)).toEqual([]);
  });

  it('shows a permission notice on 403', async () => {
    fakeApi({ company: 403, currency: 403 });
    renderPage();
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByText(/No tenés permiso para editar los datos de la empresa/)).toBeTruthy();
    expect(screen.queryByRole('radio')).toBeNull();
  });

  it('sends the whole profile, trimmed and without empty fields, and nothing by opening or leaving', async () => {
    const fetchMock = fakeApi({ profile: { ...BASE_PROFILE, website: undefined } });

    const view = renderPage();
    await openRow(/^Nombre visible/);
    view.unmount();
    expect(writesOf(fetchMock)).toEqual([]);

    renderPage();
    await openRow(/^Nombre visible/);
    fireEvent.change(screen.getByLabelText('Nombre visible'), { target: { value: '  Bravik SA  ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
    await waitFor(() => expect(writesOf(fetchMock)).toHaveLength(1));
    expect(writesOf(fetchMock)[0][0]).toBe(URL_COMPANY);
    expect(JSON.parse(String(writesOf(fetchMock)[0][1]?.body))).toStrictEqual({
      displayName: 'Bravik SA',
      legalName: 'Bravik S.A.',
      taxId: '30-71234567-8',
      supportEmail: 'soporte@bravik.com.ar',
      timezone: 'America/Argentina/Buenos_Aires',
    });
  });

  it('saves the currency without sending the company, and the time zone without the currency', async () => {
    const fetchMock = fakeApi();
    renderPage();

    fireEvent.click(await screen.findByRole('radio', { name: /Dólar estadounidense/ }));
    expect(writesOf(fetchMock)).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    await screen.findByText('Moneda por defecto actualizada.');
    expect(writesOf(fetchMock).map(([url, init]) => [url, String(init?.body)])).toEqual([
      [URL_CURRENCY, '{"currency":"USD"}'],
    ]);

    await openRow(/^Zona horaria/);
    fireEvent.change(screen.getByLabelText('Zona horaria'), { target: { value: 'America/Lima' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
    await waitFor(() => expect(writesOf(fetchMock)).toHaveLength(2));
    expect(writesOf(fetchMock)[1][0]).toBe(URL_COMPANY);
    expect(JSON.parse(String(writesOf(fetchMock)[1][1]?.body)).timezone).toBe('America/Lima');
  });

  it('says what happens with two currencies', async () => {
    fakeApi();
    renderPage();
    expect(
      await screen.findByText(
        'Para productos nuevos; los que ya existen no cambian. Podés vender en pesos y en dólares: cada pedido va en una sola moneda y los totales se muestran separados.',
      ),
    ).toBeTruthy();
  });

  it('requires a visible name and sends nothing without it', async () => {
    const fetchMock = fakeApi();
    renderPage();
    await openRow(/^Nombre visible/);
    fireEvent.change(screen.getByLabelText('Nombre visible'), { target: { value: '  ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
    expect(screen.getByText('El nombre visible es obligatorio.')).toBeTruthy();
    expect(writesOf(fetchMock)).toEqual([]);
  });

  it('leaves the currency out for who cannot change it, and keeps it for who cannot edit the company', async () => {
    fakeApi({ currency: 403 });
    const first = renderPage();
    await screen.findByRole('button', { name: /^Zona horaria/ });
    await waitFor(() => expect(screen.queryByRole('radio')).toBeNull());
    expect(screen.queryByText(/La usan los productos nuevos/)).toBeNull();
    first.unmount();

    fakeApi({ company: 403 });
    renderPage();
    expect(await screen.findByRole('radio', { name: /Peso argentino/ })).toBeTruthy();
    await screen.findByText(/No tenés permiso para editar los datos de la empresa/);
    expect(screen.queryByRole('button', { name: /^Nombre visible/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Zona horaria/ })).toBeNull();
  });

  it('says what is missing only in its own row, in two columns that hold everything', async () => {
    fakeApi({ profile: { ...BASE_PROFILE, supportEmail: undefined, website: undefined } });
    renderPage();
    const site = await screen.findByRole('button', { name: /^Sitio web/ });
    expect(site.textContent).toContain('Agregar');
    expect(screen.queryByRole('region', { name: 'Falta cargar' })).toBeNull();
    expect(screen.queryByText('Falta cargar')).toBeNull();
    // The currency sits under the preview, so neither column is left half empty.
    const preview = screen.getByRole('region', { name: 'Así ven el inicio de sesión' });
    expect(preview.parentElement?.contains(screen.getByRole('radio', { name: /Peso argentino/ }))).toBe(true);
    expect(preview.parentElement?.contains(site)).toBe(false);
    fireEvent.click(site);
    expect(screen.getByLabelText('Sitio web (opcional)')).toBeTruthy();
  });
});
