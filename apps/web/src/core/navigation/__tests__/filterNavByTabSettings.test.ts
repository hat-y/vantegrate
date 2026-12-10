import { describe, expect, it } from 'vitest';
import { createNavApp } from '@/core/navigation/createNavApp';
import { filterNavByTabSettings } from '@/core/navigation/filterNavByTabSettings';

const apps = [
  createNavApp({
    id: 'sellium',
    label: 'Sellium',
    icon: 'sellium',
    tabs: [{ id: 'customers', label: 'Clientes', slug: 'customers', componentKey: 'Y' }],
  }),
];

describe('filterNavByTabSettings', () => {
  it('fail-closed on an empty grant set in both modes', () => {
    expect(filterNavByTabSettings(apps, new Set(), 'available')).toEqual([]);
    expect(filterNavByTabSettings(apps, [], 'visible')).toEqual([]);
  });

  it('maps :available / :visible to the two modes', () => {
    const availableOnly = new Set(['tab.sellium.customers:available']);
    expect(filterNavByTabSettings(apps, availableOnly, 'available')).toHaveLength(1);
    expect(filterNavByTabSettings(apps, availableOnly, 'visible')).toEqual([]);
    const visible = new Set(['tab.sellium.customers:visible']);
    expect(filterNavByTabSettings(apps, visible, 'visible')).toHaveLength(1);
  });
});
