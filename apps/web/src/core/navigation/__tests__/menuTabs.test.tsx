// @vitest-environment jsdom
//
// A screen out of the menu (DEFAULT_ON false) is not listed in the launcher, the phone bar or the
// drawer, and stays findable in the header search (S17).
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { createNavApp } from '@/core/navigation/createNavApp';
import { resetNavigationStore, seedNavigationForTests } from '@/core/navigation/navigationStore';
import { pickMobileBarTabs } from '@/core/navigation/mobileNavHelpers';
import { AppLauncherGeneric } from '@/core/tabs/components/AppLauncherGeneric';
import { VantegrateCatalogAdapter } from '@/core/tabs/VantegrateCatalogAdapter';
import { MobileAppsDrawer } from '@/core/navigation/MobileAppsDrawer';
import GlobalSearch from '@/core/components/ui/GlobalSearch';
import { TabsProvider } from '@/core/tabs/TabsProvider';
import { TABS_CONFIG_DEFAULTS } from '@/core/tabs/seed';
import type { NavApp } from '@/core/navigation/types';

const push = vi.fn();
vi.mock('next/navigation', () => ({ usePathname: () => '/sellium/orders', useRouter: () => ({ push }) }));

const SLUGS: Record<string, string> = { Pedidos: 'orders', Clientes: 'customers', Productos: 'products' };

function sellium(flags: Record<string, boolean | undefined>): NavApp {
  const app = createNavApp({
    id: 'sellium',
    label: 'Sellium',
    icon: 'Layers',
    tabs: Object.keys(flags).map((label) => ({ id: label, label, slug: SLUGS[label]!, componentKey: label })),
  });
  return { ...app, tabs: app.tabs.map((t) => ({ ...t, DEFAULT_ON: flags[t.LABEL] })) };
}

const mixed = () => sellium({ Pedidos: true, Clientes: false, Productos: undefined });
const none = () => sellium({ Clientes: false });
const noop = () => {};
const launcher = (app: NavApp) =>
  render(
    <AppLauncherGeneric open apps={[app]} openRouteKeys={new Set()} onOpenApp={noop} onCloseApp={noop} onPickTab={noop} onClose={noop} />,
  );
const inProvider = (node: React.ReactNode) =>
  render(<TabsProvider config={TABS_CONFIG_DEFAULTS}>{node}</TabsProvider>);

beforeEach(() => {
  localStorage.clear();
  push.mockReset();
  vi.stubGlobal('BroadcastChannel', undefined);
});
afterEach(() => {
  cleanup();
  resetNavigationStore();
  vi.unstubAllGlobals();
});

describe('pantallas fuera del menú', () => {
  it('no se listan en el menú de apps; las que no dicen nada siguen', () => {
    launcher(mixed());
    const list = screen.getByTestId('app-launcher-tabs');
    expect(within(list).getAllByRole('button').map((b) => b.textContent)).toEqual(['Pedidos', 'Productos']);
  });

  it('una app con todo fuera del menú sigue en el menú de apps y lo dice', () => {
    launcher(none());
    expect(screen.getByTestId('app-launcher-tile').textContent).toContain('Sellium');
    expect(screen.getByText('Sin pantallas en el menú.')).toBeTruthy();
  });

  it('abrir esa app lleva a su primera pantalla', () => {
    inProvider(
      <VantegrateCatalogAdapter
        config={TABS_CONFIG_DEFAULTS}
        appsOverride={[none()]}
        renderLauncher={({ apps, onOpenApp }) => <button onClick={() => onOpenApp(apps[0]!)}>abrir</button>}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'abrir' }));
    expect(push).toHaveBeenCalledWith('/sellium/customers');
  });

  it('no van a la barra del celular', () => {
    expect(pickMobileBarTabs(mixed()).map((t) => t.LABEL)).toEqual(['Pedidos', 'Productos']);
  });

  it('no van al panel de apps del celular', () => {
    seedNavigationForTests([mixed()]);
    inProvider(<MobileAppsDrawer open onClose={noop} canManageSetup={false} />);
    expect(screen.queryByRole('button', { name: /Clientes/ })).toBeNull();
    expect(screen.getByRole('button', { name: /Pedidos/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Sellium/ }).textContent).toContain('2 pestañas');
  });

  it('se encuentran en el buscador del encabezado', () => {
    seedNavigationForTests([mixed()]);
    render(<GlobalSearch />);
    fireEvent.click(screen.getByRole('button', { name: 'Abrir búsqueda' }));
    fireEvent.change(screen.getByRole('searchbox', { name: 'Buscar pantalla' }), { target: { value: 'clien' } });
    const link = screen.getByRole('link', { name: /Clientes/ });
    expect(link.getAttribute('href')).toBe('/sellium/customers');
  });
});
