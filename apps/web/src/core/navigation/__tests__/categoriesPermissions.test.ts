import { describe, expect, it } from 'vitest';
import { SELLIUM_NAV } from '@/core/navigation/sellium';
import { filterNavByRequiredPermission } from '@/core/navigation/filterNavByRequiredPermission';
import { filterNavByTabSettings } from '@/core/navigation/filterNavByTabSettings';
import {
  buildTabCatalog,
  findTabsForResource,
  tabGrantKey,
} from '@/core/setup/permissions/tabCatalog';
import { capabilitiesFromGrants } from '@/core/lib/permissions/capabilitiesFromGrants';

/**
 * Categorías must follow the same permission surfaces as Clientes / Productos /
 * Pedidos: object CRUD via categories:*, launcher via REQUIRED_PERMISSION, and
 * Configuración de pestañas via tab.sellium.categories:*.
 */
describe('Categorías permission parity', () => {
  const apps = [SELLIUM_NAV];

  it('object grants map Category like other built-ins', () => {
    expect(
      [...capabilitiesFromGrants('Category', ['categories:read'])],
    ).toEqual(['read']);
    expect(
      [
        ...capabilitiesFromGrants('Category', [
          'categories:read',
          'categories:create',
          'categories:edit',
          'categories:delete',
        ]),
      ].sort(),
    ).toEqual(['create', 'delete', 'edit', 'read']);
  });

  it('hides the launcher tab without categories:read', () => {
    const filtered = filterNavByRequiredPermission(
      apps,
      new Set(['products:read', 'customers:read', 'orders:read']),
    );
    expect(filtered[0]?.tabs.map((t) => t.SLUG)).not.toContain('categories');
  });

  it('keeps the launcher tab when categories:read is present', () => {
    const filtered = filterNavByRequiredPermission(
      apps,
      new Set(['categories:read']),
    );
    expect(filtered[0]?.tabs.map((t) => t.SLUG)).toContain('categories');
  });

  it('appears in Configuración de pestañas catalog with stable grant keys', () => {
    const catalog = buildTabCatalog(apps);
    const entry = catalog.find((t) => t.tabSlug === 'categories');
    expect(entry).toMatchObject({
      appName: 'sellium',
      tabLabel: 'Categorías',
      permTab: 'categories',
    });
    expect(tabGrantKey('sellium', 'categories', 'available')).toBe(
      'tab.sellium.categories:available',
    );
    expect(tabGrantKey('sellium', 'categories', 'visible')).toBe(
      'tab.sellium.categories:visible',
    );
  });

  it('Configuración de objetos links Categoría to the Categorías tab', () => {
    const catalog = buildTabCatalog(apps);
    expect(
      findTabsForResource(catalog, 'categories', 'Category').map(
        (t) => t.tabSlug,
      ),
    ).toEqual(['categories']);
  });

  it('Configuración de pestañas can hide Categorías when Sellium tab grants exist', () => {
    const perms = new Set([
      'tab.sellium.customers:available',
      'tab.sellium.customers:visible',
      'tab.sellium.products:available',
      'tab.sellium.products:visible',
      'tab.sellium.orders:available',
      'tab.sellium.orders:visible',
      // intentionally omit categories
    ]);
    const filtered = filterNavByTabSettings(apps, perms, 'available');
    expect(filtered[0]?.tabs.map((t) => t.SLUG)).not.toContain('categories');
  });

  it('Configuración de pestañas keeps Categorías when its available grant is set', () => {
    const perms = new Set([
      'tab.sellium.categories:available',
      'tab.sellium.categories:visible',
    ]);
    const filtered = filterNavByTabSettings(apps, perms, 'available');
    expect(filtered[0]?.tabs.map((t) => t.SLUG)).toEqual(['categories']);
  });
});
