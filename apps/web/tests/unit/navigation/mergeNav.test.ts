// @vitest-environment node
// ---------------------------------------------------------------------------
// mergeNav.test.ts — unit tests for mergeNav.ts pure functions.
// Covers: REQ-DYN-001, REQ-DYN-002, REQ-DYN-003, REQ-DYN-004, REQ-DYN-005,
//         REQ-DYN-008, REQ-NEG-002.
// ---------------------------------------------------------------------------

import { describe, it, expect, vi } from 'vitest';
import {
  slugify,
  makeDynamicTabId,
  extractObjectKeyFromTabId,
  mergeCustomObjectsIntoNav,
  type ObjectLike,
} from '@/core/components/navigation/mergeNav';
import type { NavApp } from '@/core/navigation/types';

// ---------------------------------------------------------------------------
// Minimal static nav fixture (mirrors the real SELLIUM_NAV + ARCONTE_NAV)
// ---------------------------------------------------------------------------

function staticNav(): NavApp[] {
  return [
    {
      ID: 'app-sellium',
      NAME: 'sellium',
      LABEL: 'Sellium',
      ICON: 'chat_bubble',
      SORT_ORDER: 1,
      tabs: [
        {
          ID: 'tab-sellium-chat-console',
          APP_ID: 'app-sellium',
          LABEL: 'Chat Console',
          COMPONENT_KEY: 'SelliumChatConsolePage',
          SORT_ORDER: 1,
          SLUG: 'chat-console',
        },
        {
          ID: 'tab-sellium-comparator',
          APP_ID: 'app-sellium',
          LABEL: 'A/B Benchmark',
          COMPONENT_KEY: 'ComparatorPage',
          SORT_ORDER: 2,
          SLUG: 'comparator',
        },
        {
          ID: 'tab-sellium-customers',
          APP_ID: 'app-sellium',
          LABEL: 'Clientes',
          COMPONENT_KEY: 'CustomerPage',
          SORT_ORDER: 3,
          SLUG: 'customers',
        },
        {
          ID: 'tab-sellium-products',
          APP_ID: 'app-sellium',
          LABEL: 'Productos',
          COMPONENT_KEY: 'ProductPage',
          SORT_ORDER: 4,
          SLUG: 'products',
        },
        {
          ID: 'tab-sellium-categories',
          APP_ID: 'app-sellium',
          LABEL: 'Categorías',
          COMPONENT_KEY: 'CategoryPage',
          SORT_ORDER: 5,
          SLUG: 'categories',
          REQUIRED_PERMISSION: 'categories:read',
        },
        {
          ID: 'tab-sellium-orders',
          APP_ID: 'app-sellium',
          LABEL: 'Pedidos',
          COMPONENT_KEY: 'OrderPage',
          SORT_ORDER: 6,
          SLUG: 'orders',
        },
      ],
    },
    {
      ID: 'app-arconte',
      NAME: 'arconte',
      LABEL: 'Arconte',
      ICON: 'arconte',
      SORT_ORDER: 2,
      tabs: [
        {
          ID: 'tab-arconte-process',
          APP_ID: 'app-arconte',
          LABEL: 'Procesar',
          COMPONENT_KEY: 'ArconteProcessPage',
          SORT_ORDER: 1,
          SLUG: 'process',
        },
      ],
    },
  ];
}

// ---------------------------------------------------------------------------
// slugify — REQ-DYN-003
// ---------------------------------------------------------------------------

describe('slugify (REQ-DYN-003)', () => {
  it('derives slug from pluralLabel', () => {
    expect(slugify('Leads')).toBe('leads');
  });

  it('strips diacritics and replaces spaces with dashes', () => {
    expect(slugify('Órdenes de Pedido')).toBe('ordenes-de-pedido');
  });

  it('collapses non-alphanumeric runs to single dash', () => {
    expect(slugify('Leads!!')).toBe('leads');
  });

  it('trims leading and trailing dashes', () => {
    expect(slugify('--Leads--')).toBe('leads');
  });

  it('handles word boundaries (space → dash)', () => {
    expect(slugify('Customer Lead')).toBe('customer-lead');
  });

  it('returns lowercase apiName when pluralLabel is empty', () => {
    expect(slugify('')).toBe('');
  });
});

// ---------------------------------------------------------------------------
// makeDynamicTabId / extractObjectKeyFromTabId — REQ-DYN-005
// ---------------------------------------------------------------------------

describe('tab ID codec (REQ-DYN-005)', () => {
  it('encodes objectKey into dynamic tab ID', () => {
    expect(makeDynamicTabId('Lead__c')).toBe('tab-dynamic-Lead__c');
  });

  it('decodes objectKey from dynamic tab ID', () => {
    expect(extractObjectKeyFromTabId('tab-dynamic-Lead__c')).toBe('Lead__c');
  });

  it('returns null for built-in tab IDs', () => {
    expect(extractObjectKeyFromTabId('tab-sellium-customers')).toBeNull();
    expect(extractObjectKeyFromTabId('tab-sellium-chat-console')).toBeNull();
  });

  it('round-trips: encode → decode', () => {
    const key = 'Ticket__c';
    expect(extractObjectKeyFromTabId(makeDynamicTabId(key))).toBe(key);
  });
});

// ---------------------------------------------------------------------------
// mergeCustomObjectsIntoNav — REQ-DYN-001, REQ-DYN-002, REQ-DYN-004
// ---------------------------------------------------------------------------

describe('mergeCustomObjectsIntoNav (REQ-DYN-001/002/004/005/008)', () => {
  it('returns static-only nav when customObjects is empty', () => {
    const merged = mergeCustomObjectsIntoNav(staticNav(), [], Date.now());
    const sellium = merged.find((a) => a.NAME === 'sellium')!;
    // 6 built-in sellium tabs (chat-console, comparator, customers,
    // products, categories, orders); no dynamic entries appended.
    expect(sellium.tabs).toHaveLength(6);
  });

  it('appends one tile per active custom object after static tabs', () => {
    const objects: ObjectLike[] = [
      { apiName: 'Lead__c', pluralLabel: 'Leads', isActive: true },
      { apiName: 'Ticket__c', pluralLabel: 'Tickets', isActive: true },
    ];
    const merged = mergeCustomObjectsIntoNav(staticNav(), objects, Date.now());
    const sellium = merged.find((a) => a.NAME === 'sellium')!;
    // 6 built-in tabs + 2 dynamic entries (Leads, Tickets).
    expect(sellium.tabs).toHaveLength(8);
    // Dynamic entries begin at index 6 (after the 6 built-in tabs).
    const dynamicTabs = sellium.tabs.slice(6);
    expect(dynamicTabs[0].LABEL).toBe('Leads');
    expect(dynamicTabs[0].SLUG).toBe('leads');
    expect(dynamicTabs[0].COMPONENT_KEY).toBe('EntityScreen');
    expect(dynamicTabs[1].LABEL).toBe('Tickets');
    expect(dynamicTabs[1].SLUG).toBe('tickets');
  });

  it('excludes isActive: false objects', () => {
    const objects: ObjectLike[] = [
      { apiName: 'Active', pluralLabel: 'Actives', isActive: true },
      { apiName: 'Inactive', pluralLabel: 'Inactives', isActive: false },
    ];
    const merged = mergeCustomObjectsIntoNav(staticNav(), objects, Date.now());
    const sellium = merged.find((a) => a.NAME === 'sellium')!;
    // 6 built-in + 1 dynamic (Actives); Inactives is filtered out.
    expect(sellium.tabs).toHaveLength(7);
    expect(sellium.tabs[6].LABEL).toBe('Actives');
  });

  it('LABEL priority: pluralLabel > label > apiName (REQ-DYN-004)', () => {
    // pluralLabel wins. Dynamic entries begin at index 6 (after 6 built-in).
    const a: ObjectLike[] = [
      { apiName: 'Lead__c', pluralLabel: 'Leads', label: 'Lead' },
    ];
    expect(
      mergeCustomObjectsIntoNav(staticNav(), a, Date.now()).find((x) => x.NAME === 'sellium')!
        .tabs[6].LABEL,
    ).toBe('Leads');

    // label fallback
    const b: ObjectLike[] = [
      { apiName: 'Custom__c', pluralLabel: '', label: 'Custom Object' },
    ];
    expect(
      mergeCustomObjectsIntoNav(staticNav(), b, Date.now()).find((x) => x.NAME === 'sellium')!
        .tabs[6].LABEL,
    ).toBe('Custom Object');

    // apiName fallback
    const c: ObjectLike[] = [
      { apiName: 'Custom__c', pluralLabel: '', label: '' },
    ];
    expect(
      mergeCustomObjectsIntoNav(staticNav(), c, Date.now()).find((x) => x.NAME === 'sellium')!
        .tabs[6].LABEL,
    ).toBe('Custom__c');
  });

  it('trims whitespace from LABEL', () => {
    const objects: ObjectLike[] = [
      { apiName: 'Lead__c', pluralLabel: '  Leads  ', label: 'Lead' },
    ];
    const merged = mergeCustomObjectsIntoNav(staticNav(), objects, Date.now());
    // Dynamic entries begin at index 6 (after 6 built-in sellium tabs).
    expect(
      merged.find((x) => x.NAME === 'sellium')!.tabs[6].LABEL,
    ).toBe('Leads');
  });

  it('dynamic tab ID encodes objectKey (REQ-DYN-005)', () => {
    const objects: ObjectLike[] = [
      { apiName: 'Lead__c', pluralLabel: 'Leads' },
    ];
    const merged = mergeCustomObjectsIntoNav(staticNav(), objects, Date.now());
    // Dynamic entries begin at index 6 (after 6 built-in sellium tabs).
    const tab = merged.find((x) => x.NAME === 'sellium')!.tabs[6];
    expect(tab.ID).toBe('tab-dynamic-Lead__c');
    expect(tab.REQUIRED_PERMISSION).toBe('lead:read');
    expect(tab.COMPONENT_KEY).toBe('EntityScreen');
  });

  it('SORT_ORDER continues from the last built-in tab', () => {
    const objects: ObjectLike[] = [
      { apiName: 'Lead__c', pluralLabel: 'Leads' },
    ];
    const merged = mergeCustomObjectsIntoNav(staticNav(), objects, Date.now());
    const sellium = merged.find((x) => x.NAME === 'sellium')!;
    // Last built-in tab has SORT_ORDER=6, so the first dynamic tab is 7.
    expect(sellium.tabs[6].SORT_ORDER).toBe(7);
  });

  // ---- Determinism & non-mutation (REQ-DYN-002) ----

  it('is deterministic — same input → same output', () => {
    const nav = staticNav();
    const objects: ObjectLike[] = [
      { apiName: 'Lead__c', pluralLabel: 'Leads' },
    ];
    const now = Date.now();
    const a = mergeCustomObjectsIntoNav(nav, objects, now);
    const b = mergeCustomObjectsIntoNav(nav, objects, now);
    expect(a).toEqual(b);
  });

  it('does not mutate the input staticNav array', () => {
    const nav = staticNav();
    const originalLength = nav[0].tabs.length;
    mergeCustomObjectsIntoNav(nav, [{ apiName: 'Lead__c', pluralLabel: 'Leads' }], Date.now());
    expect(nav[0].tabs).toHaveLength(originalLength);
  });

  // ---- Collision policies ----

  it('drops Customer/Product/Order/Category apiNames even when pluralLabel differs from built-in slug', () => {
    const objects: ObjectLike[] = [
      { apiName: 'Customer', pluralLabel: 'Clientes' }, // would slugify to clientes ≠ customers
      { apiName: 'Product', pluralLabel: 'Productos' },
      { apiName: 'Order', pluralLabel: 'Pedidos' },
      { apiName: 'Category', pluralLabel: 'Categorías' }, // static launcher tab already exists
      { apiName: 'Lead__c', pluralLabel: 'Leads' },
    ];
    const merged = mergeCustomObjectsIntoNav(staticNav(), objects, Date.now());
    const sellium = merged.find((x) => x.NAME === 'sellium')!;
    expect(sellium.tabs.map((t) => t.SLUG)).toEqual([
      'chat-console',
      'comparator',
      'customers',
      'products',
      'categories',
      'orders',
      'leads',
    ]);
  });

  it('drops dynamic entry when slug collides with built-in static SLUG (REQ-DYN-003 collision)', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const objects: ObjectLike[] = [
        { apiName: 'DynCustomers', pluralLabel: 'Customers' }, // slugifies to 'customers' — built-in
      ];
      const merged = mergeCustomObjectsIntoNav(staticNav(), objects, Date.now());
      const sellium = merged.find((x) => x.NAME === 'sellium')!;
      // Static nav now has 6 sellium tabs (includes built-in `orders`);
      // the colliding dynamic entry is dropped, so length stays at 6.
      expect(sellium.tabs).toHaveLength(6); // not added
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining('collides with a built-in tab'),
      );
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('appends -N suffix for dynamic-vs-dynamic slug collision', () => {
    const objects: ObjectLike[] = [
      { apiName: 'LeadA__c', pluralLabel: 'Leads' },
      { apiName: 'LeadB__c', pluralLabel: 'LEADS' }, // same lowercased slug
    ];
    const merged = mergeCustomObjectsIntoNav(staticNav(), objects, Date.now());
    const sellium = merged.find((x) => x.NAME === 'sellium')!;
    // Dynamic entries begin at index 6 (after 6 built-in sellium tabs).
    expect(sellium.tabs[6].SLUG).toBe('leads');
    expect(sellium.tabs[7].SLUG).toBe('leads-2');
  });

  it('increments collision suffix correctly for three-way collision', () => {
    const objects: ObjectLike[] = [
      { apiName: 'LeadA__c', pluralLabel: 'Leads' },
      { apiName: 'LeadB__c', pluralLabel: 'LEADS' },
      { apiName: 'LeadC__c', pluralLabel: 'Leads!!' }, // collapses to 'leads'
    ];
    const merged = mergeCustomObjectsIntoNav(staticNav(), objects, Date.now());
    const sellium = merged.find((x) => x.NAME === 'sellium')!;
    // Dynamic entries begin at index 6 (after 6 built-in sellium tabs).
    expect(sellium.tabs[6].SLUG).toBe('leads');
    expect(sellium.tabs[7].SLUG).toBe('leads-2');
    expect(sellium.tabs[8].SLUG).toBe('leads-3');
  });

  it('empty pluralLabel falls back to apiName slug', () => {
    const objects: ObjectLike[] = [
      { apiName: 'Custom__c', pluralLabel: '', label: 'Custom' },
    ];
    const merged = mergeCustomObjectsIntoNav(staticNav(), objects, Date.now());
    const sellium = merged.find((x) => x.NAME === 'sellium')!;
    // Dynamic entries begin at index 6 (after 6 built-in sellium tabs).
    expect(sellium.tabs[6].SLUG).toBe('custom__c');
  });
});

// ---------------------------------------------------------------------------
// Architectural guard — REQ-NEG-002
// ---------------------------------------------------------------------------

describe('mergeNav architectural guard (REQ-NEG-002)', () => {
  it('(hard fail) mergeNav.ts does not branch on objectKey value', async () => {
    const fs = await import('fs');
    const path = await import('path');
    const filePath = path.resolve(
      __dirname,
      '../../../src/core/components/navigation/mergeNav.ts',
    );
    const content = fs.readFileSync(filePath, 'utf-8');

    const forbidden = [
      "objectKey ===",
      "switch (objectKey",
      "case 'Lead__c'",
      "case 'Ticket__c'",
      "case 'Custom__c'",
    ];
    for (const token of forbidden) {
      expect(content, `forbidden token found: "${token}"`).not.toContain(token);
    }
  });
});
