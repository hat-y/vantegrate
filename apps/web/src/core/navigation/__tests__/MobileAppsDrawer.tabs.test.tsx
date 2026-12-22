// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { createNavApp } from '@/core/navigation/createNavApp';
import { resetNavigationStore, seedNavigationForTests } from '@/core/navigation/navigationStore';
import { TabsProvider, useTabs } from '@/core/tabs/TabsProvider';
import { TABS_CONFIG_DEFAULTS } from '@/core/tabs/seed';
import type { Tab } from '@/core/tabs/types';
import { MobileAppsDrawer } from '../MobileAppsDrawer';

let mockPathname = '/sellium/orders';
const push = vi.fn();
vi.mock('next/navigation', () => ({ usePathname: () => mockPathname, useRouter: () => ({ push }) }));
vi.mock('next/link', () => ({
  default: ({ children, href, onClick, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) =>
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

const stored = (id: string, slug: string, label: string, openedAt: number, extra: Partial<Tab> = {}): Tab => ({
  id,
  kind: 'route-resolved',
  appName: 'sellium',
  tabSlug: slug,
  componentKey: slug,
  label,
  pinned: false,
  openedAt,
  lastAccessedAt: openedAt,
  membershipVersion: { counter: 1, actorId: 'seed' },
  ...extra,
});

const app = (name: string, label: string) =>
  createNavApp({ id: name, label, icon: 'Layers', tabs: [] });

const onClose = vi.fn();
const activeTab = vi.fn();
function Probe() {
  activeTab(useTabs().state.activeTabId);
  return null;
}

function open(tabs: Tab[]) {
  localStorage.setItem(
    'vantegrate:tabs:v2',
    JSON.stringify({ schemaVersion: 'v2', tabs, activeTabId: tabs[0]?.id ?? null, tombstones: [], lastSeenByActor: {}, localLamport: 2 }),
  );
  render(
    <TabsProvider config={TABS_CONFIG_DEFAULTS}>
      <Probe />
      <MobileAppsDrawer open onClose={onClose} canManageSetup={false} />
    </TabsProvider>,
  );
}

const section = () => screen.getByRole('region', { name: 'Pestañas abiertas' });
const links = () => within(section()).getAllByRole('link').map((a) => a.getAttribute('href'));
const three = () => [
  stored('o', 'orders', 'Pedidos', 20),
  stored('c', 'customers', 'Clientes', 10),
  stored('p', 'products', 'Productos', 30, { pinned: true, pinnedAt: 40 }),
];

beforeEach(() => {
  mockPathname = '/sellium/orders';
  localStorage.clear();
  vi.stubGlobal('BroadcastChannel', undefined);
  seedNavigationForTests([app('sellium', 'Sellium')]);
});

afterEach(() => {
  cleanup();
  resetNavigationStore();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe('open tabs on a phone', () => {
  it('lists them in the web bar order, marking the current and pinned ones', () => {
    open(three());
    expect(links()).toEqual(['/sellium/products', '/sellium/customers', '/sellium/orders']);
    expect(within(section()).getByRole('link', { name: /Pedidos/ }).getAttribute('aria-current')).toBe('page');
    expect(within(section()).getByRole('link', { name: /Productos/ }).querySelector('[aria-label="Fijada"]')).not.toBeNull();
    expect(within(section()).queryByText('Sellium')).toBeNull();
    expect(within(section()).queryByRole('button', { name: 'Cerrar Productos' })).toBeNull();
    expect(within(section()).getByRole('button', { name: 'Cerrar Clientes' })).toBeTruthy();
  });

  it('names the app when there is more than one', () => {
    seedNavigationForTests([app('sellium', 'Sellium'), app('arconte', 'Arconte')]);
    open([stored('c', 'customers', 'Clientes', 10)]);
    expect(within(section()).getByText('Sellium')).toBeTruthy();
  });

  it('goes to a tab and closes the sheet', () => {
    open(three());
    fireEvent.click(within(section()).getByRole('link', { name: /Clientes/ }));
    expect(push).toHaveBeenCalledWith('/sellium/customers');
    expect(activeTab).toHaveBeenLastCalledWith('c');
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('closes another tab and stays open without navigating', () => {
    open(three());
    fireEvent.click(within(section()).getByRole('button', { name: 'Cerrar Clientes' }));
    expect(links()).toEqual(['/sellium/products', '/sellium/orders']);
    expect(push).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('closing the current tab goes to the next one, else the previous one', () => {
    open(three());
    fireEvent.click(within(section()).getByRole('button', { name: 'Cerrar Pedidos' }));
    expect(push).toHaveBeenCalledWith('/sellium/customers');
  });

  it('closing the last tab goes to the landing and hides the section', () => {
    open([stored('o', 'orders', 'Pedidos', 20)]);
    fireEvent.click(within(section()).getByRole('button', { name: 'Cerrar Pedidos' }));
    expect(push).toHaveBeenCalledWith('/inicio');
    expect(screen.queryByRole('region', { name: 'Pestañas abiertas' })).toBeNull();
  });

  it('has no section when nothing is open', () => {
    open([]);
    expect(screen.queryByRole('region', { name: 'Pestañas abiertas' })).toBeNull();
  });
});
