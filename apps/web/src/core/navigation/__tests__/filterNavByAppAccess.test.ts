import { describe, expect, it } from 'vitest';
import { createNavApp } from '@/core/navigation/createNavApp';
import { filterNavByAppAccess } from '@/core/navigation/filterNavByAppAccess';
import { filterNavByTabSettings } from '@/core/navigation/filterNavByTabSettings';

const apps = [
  createNavApp({
    id: 'sellium',
    label: 'Sellium',
    icon: 'sellium',
    tabs: [
      {
        id: 'customers',
        label: 'Clientes',
        slug: 'customers',
        componentKey: 'Y',
      },
    ],
  }),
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

describe('filterNavByAppAccess', () => {
  it('fail-closed: nothing without app.* grants (empty set or unrelated grants)', () => {
    expect(filterNavByAppAccess(apps, new Set())).toEqual([]);
    expect(filterNavByAppAccess(apps, new Set(['customers:read']))).toEqual([]);
  });

  it('keeps only apps with app.<slug>:visible and no :hidden', () => {
    const perms = new Set(['app.sellium:visible', 'app.arconte:available']);
    expect(filterNavByAppAccess(apps, perms).map((a) => a.NAME)).toEqual(['sellium']);
    expect(
      filterNavByAppAccess(apps, new Set(['app.sellium:visible', 'app.sellium:hidden'])),
    ).toEqual([]);
  });

  it('hides Sellium when the profile marks it hidden', () => {
    const perms = new Set([
      'app.sellium:hidden',
      'app.arconte:visible',
      'tab.sellium.customers:available',
    ]);
    const filtered = filterNavByAppAccess(apps, perms);
    expect(filtered.map((a) => a.NAME)).toEqual(['arconte']);
  });

  it('tab.* alone cannot keep a hidden app in the launcher', () => {
    const perms = new Set([
      'app.sellium:hidden',
      'app.arconte:visible',
      'tab.arconte.process:available',
      'tab.sellium.customers:available',
      'tab.sellium.customers:visible',
    ]);
    const byApp = filterNavByAppAccess(apps, perms);
    const byTabs = filterNavByTabSettings(byApp, perms, 'available');
    expect(byTabs.map((a) => a.NAME)).toEqual(['arconte']);
  });
});
