// @vitest-environment jsdom
// ---------------------------------------------------------------------------
// registry.test.ts — T-012: assert the three COMPONENT_KEY registry entries
// resolve to renderable components via bindEntityScreen closures.
//
// The registry import chain reaches chatClient → server-only (not installed).
// Intercept before the chain resolves.
// ---------------------------------------------------------------------------

import { describe, it, expect, vi } from 'vitest';
import React from 'react';

vi.mock('@/core/modules/chat/lib/chatClient', () => ({
  chatClient: {
    listConversations: vi.fn().mockResolvedValue([]),
    listMessages: vi.fn().mockResolvedValue([]),
    sendMessage: vi.fn(),
  },
}));

vi.mock('@/core/lib/backServerFetch', () => ({
  backServerFetch: vi.fn(),
}));

vi.mock('server-only', () => ({}));

import { customRegistry } from '@/core/registry/registry.custom';

describe('customRegistry (T-012)', () => {
  const keys = [
    'CustomerPage',
    'ProductPage',
    'CategoryPage',
    'OrderPage',
  ] as const;

  for (const key of keys) {
    it(`${key} resolves to a renderable component`, () => {
      const Component = customRegistry[key];
      expect(Component).toBeDefined();
      expect(typeof Component).toBe('function');

      const el = React.createElement(Component, {});
      expect(el).toBeDefined();
      expect(el.type).toBe(Component);
    });
  }

  it('CustomerPage is no longer SuspendedCustomerTable', () => {
    const Component = customRegistry['CustomerPage'];
    expect(Component.displayName).toBe('EntityScreenBound(Customer)');
  });

  it('CategoryPage binds EntityScreen to Category', () => {
    const Component = customRegistry['CategoryPage'];
    expect(Component.displayName).toBe('EntityScreenBound(Category)');
  });

  it('OrderPage is no longer SuspendedOrdersTable', () => {
    const Component = customRegistry['OrderPage'];
    expect(Component.displayName).toBe('EntityScreenBound(Order)');
  });
});
