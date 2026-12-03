// @vitest-environment jsdom
// ---------------------------------------------------------------------------
// resolveDynamicTab.test.tsx — unit tests for the dynamic-tab dispatcher.
// Covers: REQ-DYN-005, REQ-DYN-006.
// ---------------------------------------------------------------------------

import { describe, it, expect, vi } from 'vitest';
import React from 'react';
import type { NavTab } from '@/core/navigation/types';

// Mock bindEntityScreen before importing resolveDynamicTab to avoid the
// server-only import chain (EntityScreen → customObjectsClient → backServerFetch → next/headers).
vi.mock('@/core/registry/registry.custom', () => ({
  bindEntityScreen: (objectKey: string, slug: string) => {
    const Bound = function EntityScreenBound(props: Record<string, unknown>) {
      return React.createElement('div', {
        'data-testid': 'mock-entity-screen',
        'data-object-key': objectKey,
        'data-slug': slug,
        ...props,
      });
    };
    Bound.displayName = `EntityScreenBound(${objectKey})`;
    return Bound;
  },
}));

import { resolveDynamicTab } from '@/custom/components/navigation/resolveDynamicTab';

describe('resolveDynamicTab (REQ-DYN-005/006)', () => {
  function makeDynamicTab(objectKey: string, slug: string): NavTab {
    return {
      ID: `tab-dynamic-${objectKey}`,
      APP_ID: 'app-sellium',
      LABEL: 'Test',
      COMPONENT_KEY: 'EntityScreen',
      SORT_ORDER: 99,
      SLUG: slug,
    };
  }

  it('extracts objectKey from tab-dynamic-* ID and renders EntityScreen', () => {
    const tab = makeDynamicTab('Lead__c', 'leads');
    const el = resolveDynamicTab({ appName: 'sellium', tabKey: 'leads', tab });

    expect(el).toBeDefined();
    expect(typeof el.type).toBe('function');
    expect(displayNameOf(el.type)).toBe('EntityScreenBound(Lead__c)');
  });

  it('passes objectKey and slug to EntityScreen via bindEntityScreen', () => {
    const tab = makeDynamicTab('Ticket__c', 'tickets');
    const el = resolveDynamicTab({ appName: 'sellium', tabKey: 'tickets', tab });

    expect(el).toBeDefined();
    expect(displayNameOf(el.type)).toBe('EntityScreenBound(Ticket__c)');
  });

  it('handles objectKey with special characters', () => {
    const tab = makeDynamicTab('My_Custom__c', 'my-custom');
    const el = resolveDynamicTab({
      appName: 'sellium',
      tabKey: 'my-custom',
      tab,
    });

    expect(el).toBeDefined();
    expect(displayNameOf(el.type)).toBe('EntityScreenBound(My_Custom__c)');
  });
});

function displayNameOf(
  type: string | React.JSXElementConstructor<unknown>,
): string | undefined {
  if (typeof type === 'string') return type;
  return (type as { displayName?: string }).displayName;
}
