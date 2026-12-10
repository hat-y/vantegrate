// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { NavAppDto, NavigationDto, NavTabDto } from '@vantegrate/api-types';

const mockPush = vi.fn();
vi.mock('next/navigation', () => ({
  usePathname: () => '/dashboard',
  useRouter: () => ({ push: mockPush, replace: vi.fn(), prefetch: vi.fn() }),
}));

const mockOpenAppTabs = vi.fn();
const mockOpenTabOrFocus = vi.fn();
vi.mock('@/core/tabs/useTabs', () => ({
  useTabs: () => ({
    state: { tabs: [] },
    openTabOrFocus: mockOpenTabOrFocus,
    openAppTabs: mockOpenAppTabs,
    closeAppTabs: vi.fn(),
  }),
}));

import { AppLauncher } from '@/custom/components/AppLauncher';
import { resetNavigationStore } from '@/core/navigation/navigationStore';

const tab = (slug: string, over: Partial<NavTabDto> = {}): NavTabDto => ({
  slug,
  label: slug.toUpperCase(),
  componentKey: `${slug}-key`,
  config: {},
  sortOrder: 1,
  defaultOn: true,
  ...over,
});
const app = (slug: string, tabs: NavTabDto[]): NavAppDto => ({
  slug,
  label: slug.toUpperCase(),
  sortOrder: 1,
  tabs,
});

function serve(reply: () => Response | Promise<Response>) {
  const fetchMock = vi.fn(async (_url: string) => reply());
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}
const json = (body: NavigationDto, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

async function openLauncher() {
  render(<AppLauncher />);
  fireEvent.click(screen.getByRole('button', { name: 'Selector de aplicación' }));
}
const tiles = () => screen.queryAllByTestId('app-launcher-tile').map((t) => t.getAttribute('data-app-name'));

beforeEach(() => {
  resetNavigationStore();
  mockPush.mockReset();
  mockOpenAppTabs.mockReset();
  mockOpenTabOrFocus.mockReset();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('AppLauncher driven by GET /api/navigation', () => {
  it('shows exactly the apps and tabs of the response, not the static list', async () => {
    const fetchMock = serve(() =>
      json({
        apps: [
          app('ventas', [tab('pedidos'), tab('extra', { defaultOn: false })]),
          app('logistica', []),
        ],
      }),
    );
    await openLauncher();
    await waitFor(() => expect(tiles()).toEqual(['ventas', 'logistica']));
    expect(fetchMock.mock.calls.map((c) => c[0])).toEqual(['/api/navigation']);
    // The static NavApp list (sellium/arconte) is not a source anymore.
    expect(screen.queryByText('SELLIUM')).toBeNull();
    expect(screen.queryByText('Chat Console')).toBeNull();
    // Both available and default-on tabs are listed for the selected app.
    expect(screen.getByText('PEDIDOS')).toBeTruthy();
    expect(screen.getByText('EXTRA')).toBeTruthy();
  });

  it('picking a tab opens that (available) tab', async () => {
    serve(() => json({ apps: [app('ventas', [tab('pedidos'), tab('extra', { defaultOn: false })])] }));
    await openLauncher();
    await waitFor(() => expect(tiles()).toEqual(['ventas']));
    fireEvent.click(screen.getByText('EXTRA'));
    expect(mockOpenTabOrFocus).toHaveBeenCalledWith(
      expect.objectContaining({ appName: 'ventas', tabSlug: 'extra', componentKey: 'extra-key' }),
    );
  });

  it('opening an app opens only the default-on (visible) tabs', async () => {
    serve(() => json({ apps: [app('ventas', [tab('pedidos'), tab('extra', { defaultOn: false })])] }));
    await openLauncher();
    await waitFor(() => expect(tiles()).toEqual(['ventas']));
    fireEvent.click(screen.getAllByTestId('app-launcher-tile')[0]);
    expect(mockOpenAppTabs).toHaveBeenCalledTimes(1);
    expect(mockOpenAppTabs.mock.calls[0][0].map((t: { tabSlug: string }) => t.tabSlug)).toEqual(['pedidos']);
  });

  it('shows nothing for an empty grant set', async () => {
    const fetchMock = serve(() => json({ apps: [] }));
    await openLauncher();
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(tiles()).toEqual([]);
  });

  it('shows nothing and a Spanish error when /api/navigation fails (never the static list)', async () => {
    serve(() => new Response('{}', { status: 500 }));
    await openLauncher();
    expect((await screen.findByRole('alert')).textContent).toBe('No se pudo cargar la navegación.');
    expect(tiles()).toEqual([]);
    expect(screen.queryByText('Sellium')).toBeNull();
  });

  it('shows nothing and the error when the request itself rejects', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new TypeError('net'))));
    await openLauncher();
    expect((await screen.findByRole('alert')).textContent).toBe('No se pudo cargar la navegación.');
    expect(tiles()).toEqual([]);
  });

  it('shows nothing while loading', async () => {
    serve(() => new Promise<Response>(() => {}));
    await openLauncher();
    expect(tiles()).toEqual([]);
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
