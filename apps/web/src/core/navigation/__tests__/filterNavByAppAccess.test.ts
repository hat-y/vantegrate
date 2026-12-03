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
  it('fail-open when user has no app.* grants', () => {
    const filtered = filterNavByAppAccess(apps, new Set(['customers:read']));
    expect(filtered.map((a) => a.NAME)).toEqual(['sellium', 'arconte']);
  });

  it('hides Sellium when the profile marks it hidden', () => {
    const perms = new Set([
      'app.sellium:hidden',
      'app.arconte:available',
      'tab.sellium.customers:available',
    ]);
    const filtered = filterNavByAppAccess(apps, perms);
    expect(filtered.map((a) => a.NAME)).toEqual(['arconte']);
  });

  it('tab.* alone cannot keep a hidden app in the launcher', () => {
    const perms = new Set([
      'app.sellium:hidden',
      'app.arconte:available',
      'tab.sellium.customers:available',
      'tab.sellium.customers:visible',
    ]);
    const byApp = filterNavByAppAccess(apps, perms);
    const byTabs = filterNavByTabSettings(byApp, perms, 'available');
    expect(byTabs.map((a) => a.NAME)).toEqual(['arconte']);
  });
});
