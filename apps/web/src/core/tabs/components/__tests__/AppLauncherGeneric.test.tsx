// @vitest-environment jsdom
// Unit coverage for AppLauncherGeneric — popover width + selection model.

import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/react';

afterEach(() => cleanup());

vi.mock('next/navigation', () => ({
  usePathname: () => '/dashboard',
}));

import { AppLauncherGeneric } from '@/core/tabs/components/AppLauncherGeneric';
import { SELLIUM_NAV } from '@/core/navigation/sellium';
import type { NavApp, NavTab } from '@/core/tabs/types';

function makeNavApp(overrides: Partial<NavApp> = {}): NavApp {
  const tabs: NavTab[] = overrides.tabs ?? [
    {
      ID: 'tab-foo-overview',
      APP_ID: 'app-foo',
      LABEL: 'Overview',
      COMPONENT_KEY: 'FooOverviewPage',
      SORT_ORDER: 1,
      SLUG: 'overview',
    },
    {
      ID: 'tab-foo-detail',
      APP_ID: 'app-foo',
      LABEL: 'Detail',
      COMPONENT_KEY: 'FooDetailPage',
      SORT_ORDER: 2,
      SLUG: 'detail',
    },
  ];
  return {
    ID: 'app-foo',
    NAME: 'foo',
    LABEL: 'Foo',
    ICON: null,
    SORT_ORDER: 1,
    tabs,
    ...overrides,
  };
}

const noop = (): void => undefined;

describe('AppLauncherGeneric', () => {
  it('renders with the pre-change width (w-[480px])', () => {
    const { container } = render(
      <AppLauncherGeneric
        open
        apps={[SELLIUM_NAV, makeNavApp()]}
        openRouteKeys={new Set<string>()}
        onOpenApp={noop}
        onCloseApp={noop}
        onPickTab={noop}
        onClose={noop}
      />,
    );

    const panel = container.querySelector(
      '[data-testid="app-launcher"]',
    ) as HTMLElement | null;
    expect(panel).not.toBeNull();
    const classes = panel?.className ?? '';
    expect(classes).toContain('w-[480px]');
    expect(classes).not.toContain('w-[600px]');
  });

  it('renders nothing when closed regardless of width class', () => {
    const { container } = render(
      <AppLauncherGeneric
        open={false}
        apps={[SELLIUM_NAV]}
        openRouteKeys={new Set<string>()}
        onOpenApp={noop}
        onCloseApp={noop}
        onPickTab={noop}
        onClose={noop}
      />,
    );

    expect(container.firstChild).toBeNull();
  });

  it('shows pestañas for the first app without requiring hover', () => {
    const { getByTestId, getByText, queryByTestId } = render(
      <AppLauncherGeneric
        open
        apps={[SELLIUM_NAV]}
        openRouteKeys={new Set<string>()}
        onOpenApp={noop}
        onCloseApp={noop}
        onPickTab={noop}
        onClose={noop}
      />,
    );

    expect(getByTestId('app-launcher-tabs')).toBeTruthy();
    expect(
      getByText('Abrí una pestaña, o la app completa desde la izquierda.'),
    ).toBeTruthy();
    expect(queryByTestId('app-launcher-open-all')).toBeNull();
  });

  it('clicking an app tile opens all of its tabs', () => {
    const onOpenApp = vi.fn();
    const onClose = vi.fn();
    const { getAllByTestId } = render(
      <AppLauncherGeneric
        open
        apps={[SELLIUM_NAV]}
        openRouteKeys={new Set<string>()}
        onOpenApp={onOpenApp}
        onCloseApp={noop}
        onPickTab={noop}
        onClose={onClose}
      />,
    );

    getAllByTestId('app-launcher-tile')[0]?.click();
    expect(onOpenApp).toHaveBeenCalledTimes(1);
    expect(onOpenApp.mock.calls[0]?.[0]?.NAME).toBe(SELLIUM_NAV.NAME);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
