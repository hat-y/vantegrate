// @vitest-environment node
// ---------------------------------------------------------------------------
// customNavigation.test.ts — unit tests for the server resolver.
// Covers: REQ-DYN-007 (server cache), REQ-DYN-001 (merge).
// ---------------------------------------------------------------------------

import { describe, it, expect, vi, beforeEach } from 'vitest';

// Use vi.hoisted to avoid the hoisting race.
const { mockListObjects } = vi.hoisted(() => ({
  mockListObjects: vi.fn(),
}));

vi.mock('@/custom/lib/customObjectsClient', () => ({
  listObjects: mockListObjects,
}));

vi.mock('next/cache', () => ({
  unstable_cache: (fn: () => unknown) => fn,
}));

import { resolveCustomNavigation } from '@/custom/components/navigation/customNavigation';

describe('resolveCustomNavigation (REQ-DYN-001/007)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('returns static-only nav when listObjects returns empty', async () => {
    mockListObjects.mockResolvedValue([]);
    const nav = await resolveCustomNavigation('admin');
    const sellium = nav.find((a) => a.NAME === 'sellium')!;
    expect(sellium.tabs).toHaveLength(5);
  });

  it('merges dynamic objects into static nav', async () => {
    mockListObjects.mockResolvedValue([
      { apiName: 'Lead__c', pluralLabel: 'Leads', isActive: true },
    ]);
    const nav = await resolveCustomNavigation('admin');
    const sellium = nav.find((a) => a.NAME === 'sellium')!;
    expect(sellium.tabs).toHaveLength(6);
    const dynamicTab = sellium.tabs[5];
    expect(dynamicTab.LABEL).toBe('Leads');
    expect(dynamicTab.ID).toBe('tab-dynamic-Lead__c');
  });

  it('catches listObjects errors and returns static-only nav', async () => {
    mockListObjects.mockRejectedValue(new Error('BFF unreachable'));
    const nav = await resolveCustomNavigation('admin');
    const sellium = nav.find((a) => a.NAME === 'sellium')!;
    expect(sellium.tabs).toHaveLength(5);
  });

  it('excludes isActive: false objects', async () => {
    mockListObjects.mockResolvedValue([
      { apiName: 'Lead__c', pluralLabel: 'Leads', isActive: false },
    ]);
    const nav = await resolveCustomNavigation('admin');
    const sellium = nav.find((a) => a.NAME === 'sellium')!;
    expect(sellium.tabs).toHaveLength(5);
  });
});
