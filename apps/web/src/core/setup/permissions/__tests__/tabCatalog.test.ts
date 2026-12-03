import { describe, expect, it } from 'vitest';
import { createNavApp } from '@/core/navigation/createNavApp';
import { filterNavByTabSettings } from '@/core/navigation/filterNavByTabSettings';
import {
  buildTabCatalog,
  findOrphanTabs,
  findTabsForResource,
  grantsToTabMatrix,
  isTabAvailable,
  isTabGrantKey,
  tabGrantKey,
  tabMatrixToGrants,
  tabPermSegment,
} from '@/core/setup/permissions/tabCatalog';
import { makeDynamicTabId } from '@/core/components/navigation/mergeNav';
import { combineMatrices, matrixToGrants } from '@/core/setup/permissions/grantsMatrix';
import { FALLBACK_OBJECT_CATALOG } from '@/core/setup/permissions/objectCatalog';

describe('tabCatalog', () => {
  it('normalizes hyphenated slugs for permission keys', () => {
    expect(tabPermSegment('chat-console')).toBe('chat_console');
    expect(tabGrantKey('sellium', 'chat-console', 'available')).toBe(
      'tab.sellium.chat_console:available',
    );
  });

  it('builds catalog from nav apps', () => {
    const app = createNavApp({
      id: 'sellium',
      label: 'Sellium',
      icon: 'sellium',
      tabs: [
        {
          id: 'chat',
          label: 'Chat Console',
          slug: 'chat-console',
          componentKey: 'SelliumChatConsolePage',
        },
      ],
    });
    const catalog = buildTabCatalog([app]);
    expect(catalog).toHaveLength(1);
    expect(catalog[0]?.permTab).toBe('chat_console');
  });

  it('Visible implies Available when converting matrix to grants', () => {
    const app = createNavApp({
      id: 'sellium',
      label: 'Sellium',
      icon: 'sellium',
      tabs: [
        {
          id: 'chat',
          label: 'Chat',
          slug: 'chat-console',
          componentKey: 'X',
        },
      ],
    });
    const catalog = buildTabCatalog([app]);
    const rows = grantsToTabMatrix([], catalog).map((r) => ({
      ...r,
      visible: true,
      available: false,
    }));
    const grants = tabMatrixToGrants(rows, ['customers:read']);
    expect(grants).toContain('tab.sellium.chat_console:available');
    expect(grants).toContain('tab.sellium.chat_console:visible');
    expect(grants).toContain('customers:read');
  });

  it('preserves tab grants when saving object matrix', () => {
    const existing = [
      'customers:read',
      'tab.sellium.chat_console:available',
      'tab.sellium.chat_console:visible',
      'app.sellium:hidden',
    ];
    const objectRows = matrixToGrants(
      [
        {
          resource: 'customers',
          label: 'Cliente',
          canRead: true,
          canCreate: false,
          canEdit: false,
          canDelete: false,
        },
      ],
      [],
      FALLBACK_OBJECT_CATALOG,
    );
    // Simulate combineMatrices path: object save must keep tab keys.
    const withoutOwned = existing.filter((k) => !k.startsWith('customers'));
    // Use real combineMatrices with empty field matrix
    const next = combineMatrices(
      [
        {
          resource: 'customers',
          label: 'Cliente',
          canRead: true,
          canCreate: false,
          canEdit: false,
          canDelete: false,
        },
      ],
      [],
      existing,
      FALLBACK_OBJECT_CATALOG,
    );
    expect(next).toContain('tab.sellium.chat_console:available');
    expect(next).toContain('tab.sellium.chat_console:visible');
    expect(next).toContain('app.sellium:hidden');
    expect(isTabGrantKey('tab.sellium.chat_console:available')).toBe(true);
    expect(objectRows).toContain('customers:read');
    expect(withoutOwned.some(isTabGrantKey)).toBe(true);
  });

  it('findTabsForResource matches built-in slug and dynamic apiName', () => {
    const catalog = [
      {
        appName: 'sellium',
        appLabel: 'Sellium',
        tabSlug: 'customers',
        tabLabel: 'Clientes',
        tabId: 'tab-sellium-customers',
        permApp: 'sellium',
        permTab: 'customers',
      },
      {
        appName: 'sellium',
        appLabel: 'Sellium',
        tabSlug: 'categories',
        tabLabel: 'Categories',
        tabId: makeDynamicTabId('Category'),
        permApp: 'sellium',
        permTab: 'categories',
      },
    ];
    expect(findTabsForResource(catalog, 'customers').map((t) => t.tabSlug)).toEqual([
      'customers',
    ]);
    expect(
      findTabsForResource(catalog, 'category', 'Category').map((t) => t.tabSlug),
    ).toEqual(['categories']);
  });

  it('findTabsForResource prefers built-in over dynamic duplicate', () => {
    const catalog = [
      {
        appName: 'sellium',
        appLabel: 'Sellium',
        tabSlug: 'customers',
        tabLabel: 'Clientes',
        tabId: 'tab-sellium-customers',
        permApp: 'sellium',
        permTab: 'customers',
      },
      {
        appName: 'sellium',
        appLabel: 'Sellium',
        tabSlug: 'clientes',
        tabLabel: 'Clientes',
        tabId: makeDynamicTabId('Customer'),
        permApp: 'sellium',
        permTab: 'clientes',
      },
    ];
    expect(
      findTabsForResource(catalog, 'customers', 'Customer').map((t) => t.tabId),
    ).toEqual(['tab-sellium-customers']);
  });

  it('findOrphanTabs keeps console-only tabs', () => {
    const app = createNavApp({
      id: 'sellium',
      label: 'Sellium',
      icon: 'sellium',
      tabs: [
        {
          id: 'chat',
          label: 'Chat',
          slug: 'chat-console',
          componentKey: 'X',
        },
        {
          id: 'customers',
          label: 'Clientes',
          slug: 'customers',
          componentKey: 'Y',
        },
      ],
    });
    const catalog = buildTabCatalog([app]);
    const orphans = findOrphanTabs(catalog, [
      { resource: 'customers', apiName: 'Customer' },
    ]);
    expect(orphans.map((t) => t.tabSlug)).toEqual(['chat-console']);
  });
});

describe('filterNavByTabSettings', () => {
  const apps = [
    createNavApp({
      id: 'sellium',
      label: 'Sellium',
      icon: 'sellium',
      tabs: [
        {
          id: 'chat',
          label: 'Chat',
          slug: 'chat-console',
          componentKey: 'X',
        },
        {
          id: 'customers',
          label: 'Clientes',
          slug: 'customers',
          componentKey: 'Y',
        },
      ],
    }),
  ];

  it('fail-open when user has no tab grants', () => {
    const filtered = filterNavByTabSettings(apps, new Set(['customers:read']));
    expect(filtered[0]?.tabs).toHaveLength(2);
  });

  it('filters to Available tabs when tab grants exist', () => {
    const perms = new Set([
      'tab.sellium.chat_console:available',
      'tab.sellium.chat_console:visible',
    ]);
    const filtered = filterNavByTabSettings(apps, perms, 'available');
    expect(filtered[0]?.tabs.map((t) => t.SLUG)).toEqual(['chat-console']);
    expect(isTabAvailable(perms, 'sellium', 'customers')).toBe(false);
  });

  it('keeps apps without their own tab grants (per-app fail-open)', () => {
    const withArconte = [
      ...apps,
      createNavApp({
        id: 'arconte',
        label: 'Arconte',
        icon: 'arconte',
        tabs: [
          {
            id: 'process',
            label: 'Procesar',
            slug: 'process',
            componentKey: 'ArconteProcessPage',
          },
        ],
      }),
    ];
    const perms = new Set(['tab.sellium.chat_console:available']);
    const filtered = filterNavByTabSettings(withArconte, perms, 'available');
    expect(filtered.map((a) => a.NAME)).toEqual(['sellium', 'arconte']);
    expect(
      filtered.find((a) => a.NAME === 'arconte')?.tabs.map((t) => t.SLUG),
    ).toEqual(['process']);
    expect(
      filtered.find((a) => a.NAME === 'sellium')?.tabs.map((t) => t.SLUG),
    ).toEqual(['chat-console']);
  });
});
