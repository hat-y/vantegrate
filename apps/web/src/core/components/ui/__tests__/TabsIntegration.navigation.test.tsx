// @vitest-environment jsdom
// TabsIntegration auto-tracks visited URLs only for tabs the backend navigation returns
// (GET /api/navigation, Rust default-deny): nothing while loading, on error, or for a tab
// that is not in the response.
import React, { useEffect } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import type { NavigationDto } from '@vantegrate/api-types';

let mockPathname = '/';
vi.mock('next/navigation', () => ({
  usePathname: () => mockPathname,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
}));
vi.mock('@/core/tabs/persistence', () => ({
  readPersisted: () => ({ shape: null, evictionReason: 'absent' }),
  writePersisted: vi.fn(),
  clearPersisted: vi.fn(),
}));
vi.mock('@/core/tabs/broadcast', async () => {
  const actual = await vi.importActual<typeof import('@/core/tabs/broadcast')>('@/core/tabs/broadcast');
  return { ...actual, getChannelCtor: () => undefined };
});

import { TabsIntegration } from '@/core/components/ui/TabsIntegration';
import { useTabs } from '@/core/tabs/useTabs';
import type { TabsContextValue } from '@/core/tabs/TabsProvider';
import { refreshNavigation, resetNavigationStore } from '@/core/navigation/navigationStore';

const nav: NavigationDto = {
  apps: [
    {
      slug: 'ventas',
      label: 'Ventas',
      sortOrder: 1,
      tabs: [
        { slug: 'pedidos', label: 'Pedidos', componentKey: 'OrderPage', config: {}, sortOrder: 1, defaultOn: true },
        { slug: 'leads', label: 'Leads', objectApiName: 'Lead__c', config: {}, sortOrder: 2, defaultOn: false },
      ],
    },
  ],
};

const captured: { current: TabsContextValue | null } = { current: null };
function Harness(): null {
  const ctx = useTabs();
  useEffect(() => {
    captured.current = ctx;
  });
  return null;
}

const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 30)); });
const slugs = () => captured.current!.state.tabs.map((t) => `${t.appName}/${t.tabSlug}`);
const mount = async () => {
  render(<TabsIntegration><Harness /></TabsIntegration>);
  await flush();
};

beforeEach(() => {
  resetNavigationStore();
  captured.current = null;
  mockPathname = '/';
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  resetNavigationStore();
});

const serve = (res: () => Promise<unknown>) => vi.stubGlobal('fetch', vi.fn(res));
const okJson = (b: unknown) => Promise.resolve({ ok: true, status: 200, json: async () => b });

describe('TabsIntegration driven by /api/navigation', () => {
  it('opens a returned tab, including an object tab', async () => {
    serve(() => okJson(nav));
    mockPathname = '/ventas/pedidos';
    await mount();
    expect(slugs()).toContain('ventas/pedidos');
  });

  it('opens an object tab the backend returned (no client grant re-check)', async () => {
    serve(() => okJson(nav));
    mockPathname = '/ventas/leads';
    await mount();
    expect(slugs()).toContain('ventas/leads');
  });

  it('does not open a tab missing from the response (the old static list is not used)', async () => {
    serve(() => okJson(nav));
    mockPathname = '/sellium/chat-console';
    await mount();
    expect(slugs().some((s) => s.startsWith('sellium/'))).toBe(false);
  });

  it('empty grants -> nothing opens', async () => {
    serve(() => okJson({ apps: [] }));
    mockPathname = '/ventas/pedidos';
    await mount();
    expect(slugs().some((s) => s.startsWith('ventas/'))).toBe(false);
  });

  it('navigation error -> nothing opens', async () => {
    serve(() => Promise.resolve({ ok: false, status: 500, json: async () => ({}) }));
    mockPathname = '/ventas/pedidos';
    await mount();
    expect(slugs().some((s) => s.startsWith('ventas/'))).toBe(false);
  });

  it('a deep link visited during a navigation error is opened after recovery', async () => {
    let healthy = false;
    serve(() => (healthy ? okJson(nav) : Promise.resolve({ ok: false, status: 503, json: async () => ({}) })));
    mockPathname = '/ventas/pedidos';
    await mount();
    expect(slugs().some((s) => s.startsWith('ventas/'))).toBe(false);

    healthy = true;
    await act(async () => {
      await refreshNavigation();
    });
    await flush();
    expect(slugs()).toContain('ventas/pedidos');
  });

  it('a path that was really denied stays closed after a later successful reload', async () => {
    serve(() => okJson(nav));
    mockPathname = '/sellium/chat-console';
    await mount();
    await act(async () => {
      await refreshNavigation();
    });
    await flush();
    expect(slugs().some((s) => s.startsWith('sellium/'))).toBe(false);
  });
});
