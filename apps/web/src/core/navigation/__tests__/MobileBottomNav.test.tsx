// @vitest-environment jsdom
import React, { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { createNavApp } from '@/core/navigation/createNavApp';
import { resetNavigationStore, seedNavigationForTests } from '@/core/navigation/navigationStore';
import { MobileBottomNav } from '../MobileBottomNav';
import { MobileAppsDrawer } from '../MobileAppsDrawer';

let mockPathname = '/sellium/panel';
const pushMock = vi.fn();

vi.mock('next/navigation', () => ({
  usePathname: () => mockPathname,
  useRouter: () => ({
    push: pushMock,
    replace: vi.fn(),
    prefetch: vi.fn(),
  }),
}));

vi.mock('next/link', () => ({
  default: ({
    children,
    href,
    onClick,
    ...props
  }: {
    children: React.ReactNode;
    href: string;
    onClick?: React.MouseEventHandler<HTMLAnchorElement>;
  }) =>
    React.createElement(
      'a',
      {
        href,
        onClick: (e: React.MouseEvent<HTMLAnchorElement>) => {
          e.preventDefault();
          onClick?.(e);
        },
        ...props,
      },
      children,
    ),
}));

const openTabOrFocusMock = vi.fn();
const openAppTabsMock = vi.fn();
const closeAppTabsMock = vi.fn();

vi.mock('@/core/tabs/useTabs', () => ({
  useTabs: () => ({
    state: {
      tabs: [],
      activeTabId: null,
      capModalPending: null,
      tombstones: [],
      lastSeenByActor: {},
      localLamport: 1,
    },
    dispatch: vi.fn(),
    openTabOrFocus: openTabOrFocusMock,
    openAppTabs: openAppTabsMock,
    closeAppTabs: closeAppTabsMock,
    closeTab: vi.fn(),
    pinTab: vi.fn(),
    unpinTab: vi.fn(),
    moveTab: vi.fn(),
    activateTab: vi.fn(),
    reopenLastClosed: vi.fn(),
    clear: vi.fn(),
    hydrate: vi.fn(),
  }),
}));

const selliumBase = createNavApp({
  id: 'sellium',
  label: 'Sellium',
  icon: 'chat_bubble',
  tabs: [
    { id: 'panel', label: 'Panel', slug: 'panel', componentKey: 'SelliumPanelPage' },
    { id: 'chat-console', label: 'Consola', slug: 'chat-console', componentKey: 'SelliumChatConsolePage' },
    { id: 'customers', label: 'Clientes', slug: 'customers', componentKey: 'CustomerPage' },
    { id: 'products', label: 'Productos', slug: 'products', componentKey: 'ProductPage' },
    { id: 'orders', label: 'Pedidos', slug: 'orders', componentKey: 'OrderPage' },
  ],
});

const SELLIUM = {
  ...selliumBase,
  tabs: selliumBase.tabs.map((tab) => ({
    ...tab,
    DEFAULT_ON: ['panel', 'chat-console', 'orders'].includes(tab.SLUG),
  })),
};

const arconteBase = createNavApp({
  id: 'arconte',
  label: 'Arconte',
  icon: 'arconte',
  tabs: [
    { id: 'mesa', label: 'Mesa de entrada', slug: 'mesa', componentKey: 'ArconteMesaPage' },
    { id: 'estadisticas', label: 'Estadísticas', slug: 'estadisticas', componentKey: 'InsightsPage' },
  ],
});

const ARCONTE = {
  ...arconteBase,
  tabs: arconteBase.tabs.map((tab) => ({ ...tab, DEFAULT_ON: true })),
};

function TestHost({
  vantios = true,
  canManageSetup = true,
}: {
  vantios?: boolean;
  canManageSetup?: boolean;
}) {
  const [vantiosOpen, setVantiosOpen] = useState(false);
  const [appsOpen, setAppsOpen] = useState(false);
  return (
    <>
      <MobileBottomNav
        vantios={vantios}
        vantiosOpen={vantiosOpen}
        onToggleVantios={() => setVantiosOpen((v) => !v)}
        appsOpen={appsOpen}
        onToggleApps={() => setAppsOpen((v) => !v)}
        onNavigate={() => {
          setAppsOpen(false);
          setVantiosOpen(false);
        }}
      />
      <MobileAppsDrawer
        open={appsOpen}
        onClose={() => setAppsOpen(false)}
        canManageSetup={canManageSetup}
      />
    </>
  );
}

beforeEach(() => {
  mockPathname = '/sellium/panel';
  pushMock.mockReset();
  openTabOrFocusMock.mockReset();
  openAppTabsMock.mockReset();
  closeAppTabsMock.mockReset();
  seedNavigationForTests([SELLIUM, ARCONTE]);
});

afterEach(() => {
  cleanup();
  resetNavigationStore();
  document.body.style.overflow = '';
});

describe('MobileBottomNav & MobileAppsDrawer', () => {
  it('renders 5 slots with VantiOS enabled and navigates cleanly when clicking a bottom bar tab', () => {
    render(<TestHost vantios />);
    const nav = screen.getByRole('navigation', { name: 'Navegación móvil' });
    const buttons = within(nav).getAllByRole('button');
    expect(buttons.map((b) => b.textContent)).toEqual([
      'Panel',
      'Consola',
      'VantiOS',
      'Pedidos',
      'Apps',
    ]);

    const vantios = within(nav).getByRole('button', { name: 'VantiOS' });
    expect(vantios.querySelector('svg.vantios-logo')).toBeTruthy();
    expect(vantios.querySelector('.vantios-mark')).toBeNull();
    expect(within(nav).getByRole('button', { name: 'Panel' }).getAttribute('aria-current')).toBe('page');
    fireEvent.click(within(nav).getByRole('button', { name: 'Consola' }));
    expect(openTabOrFocusMock).toHaveBeenCalledWith(
      expect.objectContaining({ appName: 'sellium', tabSlug: 'chat-console' }),
    );
    expect(pushMock).toHaveBeenCalledWith('/sellium/chat-console');
  });

  it('omits VantiOS center slot cleanly when VantiOS is disabled', () => {
    render(<TestHost vantios={false} />);
    const nav = screen.getByRole('navigation', { name: 'Navegación móvil' });
    const buttons = within(nav).getAllByRole('button');
    expect(buttons.map((b) => b.textContent)).toEqual(['Panel', 'Consola', 'Pedidos', 'Apps']);
  });

  it('opens the Aplicaciones drawer showing apps, all tabs (with En barra badge), and navigates on click', () => {
    render(<TestHost vantios canManageSetup />);
    expect(screen.queryByRole('dialog', { name: 'Aplicaciones' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Apps' }));
    const dialog = screen.getByRole('dialog', { name: 'Aplicaciones' });
    expect(within(dialog).getByText('Sellium')).toBeTruthy();
    expect(within(dialog).getByText('Arconte')).toBeTruthy();
    for (const listed of ['Panel', 'Consola', 'Pedidos']) {
      expect(within(dialog).getByText(listed)).toBeTruthy();
    }
    // Out of the menu (DEFAULT_ON false): not listed.
    expect(within(dialog).queryByText('Clientes')).toBeNull();
    expect(within(dialog).queryByText('Productos')).toBeNull();
    expect(within(dialog).getAllByText('En barra')).toHaveLength(3);
    expect(within(dialog).getByRole('link', { name: /Configuración/ }).getAttribute('href')).toBe('/setup');

    fireEvent.click(within(dialog).getByRole('button', { name: /Pedidos/ }));
    expect(pushMock).toHaveBeenCalledWith('/sellium/orders');
    expect(screen.queryByRole('dialog', { name: 'Aplicaciones' })).toBeNull();
  });

  it('hides Configuración when canManageSetup is false and closes on Escape', () => {
    render(<TestHost vantios canManageSetup={false} />);
    fireEvent.click(screen.getByRole('button', { name: 'Apps' }));
    const dialog = screen.getByRole('dialog', { name: 'Aplicaciones' });
    expect(within(dialog).queryByRole('link', { name: /Configuración/ })).toBeNull();

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Aplicaciones' })).toBeNull();
  });
});
