import React from 'react';
import { ComponentRegistry } from './types';
import { createMergedRegistry } from '@/core/registry/componentRegistry';
import ChatInboxPage from '@/core/modules/chat/pages/inbox/page';
import SelliumChatConsolePage from '@/core/pages/sellium/chat-console/page';
import SelliumPanelPage from '@/core/pages/sellium/panel/page';
import ArconteInboxPage from '@/core/modules/arconte/pages/inbox/page';
import { ArconteConsolePage } from '@/core/modules/arconte/pages/placeholders/page';
import ArconteStatsPage from '@/core/modules/arconte/pages/insights/page';
import AccountsPage from '@/core/pages/accounts/AccountsPage';
import EntityScreen from '@/core/components/entity/EntityScreen';

/**
 * Custom Registry for the Client.
 * Register client-specific page components here.
 *
 * Pages whose data is fetched in the server layer live under
 * `src/app/(app)/<route>/page.tsx` as Suspense-routed server components.
 * The COMPONENT_KEY in core/navigation maps to those route pages, so
 * the merged registry aliases each nav key to its SuspenseBody
 * component for type-stable rendering.
 *
 * Keys referenced by this registry:
 *   ChatInboxPage            — legacy direct route /chat/inbox
 *   SelliumChatConsolePage   — sellium Chat Console tab (canonical URL
 *                              /sellium/chat-console, wraps ChatInboxPage)
 *   SelliumPanelPage         — sellium Panel tab (/sellium/panel, real figures)
 *   ArconteInboxPage         — arconte Mesa de entrada tab (/arconte/mesa-de-entrada)
 *   ArconteStatsPage — arconte Estadísticas tab; ArconteConsolePage — Consola tab (placeholder)
 *   CustomerPage             — customers NavApp tab (/sellium/customers)
 *   ProductPage              — products NavApp tab (/sellium/products)
 *   CategoryPage             — Categorías NavApp tab (/sellium/categories)
 *   OrderPage                — orders NavApp tab (/sellium/orders)
 *
 * AccountsPage lives in `src/core/pages/accounts/` and is registered here
 * (moved out of core as of REQ-CCB-008).
 * UsersPage lives in `src/core/pages/` (file exists) but is intentionally NOT
 * registered (admin-users-rewire-to-backend follow-up).
 */

// ---------------------------------------------------------------------------
// bindEntityScreen — closure-per-key factory for the registry.
//
// Design decision (tasks.md T-011): closure-per-key
// (`bindEntityScreen('Customer')` returns a per-object component bound to
// that objectKey). This keeps COMPONENT_KEY strings stable so SELLIUM_NAV
// and findTabInNav keep working without a migration.
// ---------------------------------------------------------------------------

export function bindEntityScreen(
  objectKey: string,
  slug: string,
): React.ComponentType<Record<string, unknown>> {
  const BoundScreen = function EntityScreenBound(
    props: Record<string, unknown>,
  ) {
    const searchParams = props.searchParams as
      | Promise<{ mode?: string; page?: string }>
      | undefined;
    return React.createElement(EntityScreen, {
      objectKey,
      slug,
      searchParams,
    });
  };

  BoundScreen.displayName = `EntityScreenBound(${objectKey})`;
  return BoundScreen as React.ComponentType<Record<string, unknown>>;
}

export const customRegistry: ComponentRegistry = {
  ChatInboxPage,
  SelliumChatConsolePage,
  SelliumPanelPage,
  ArconteInboxPage,
  ArconteStatsPage,
  ArconteConsolePage,
  // Tenants seeded before the Arconte screens still have the pilot tab: it opens the inbox.
  ArconteProcessPage: ArconteInboxPage,
  AccountsPage,
  // NavApp pages resolve through the generic EntityScreen closure
  // (see bindEntityScreen above).
  CustomerPage: bindEntityScreen('Customer', 'customers'),
  ProductPage: bindEntityScreen('Product', 'products'),
  CategoryPage: bindEntityScreen('Category', 'categories'),
  OrderPage: bindEntityScreen('Order', 'orders'),
};


/**
 * The canonical merged registry. Core + custom, composed via the
 * `createMergedRegistry` builder from core. Every consumer that needs
 * the full component lookup should import from here.
 */
export const mergedRegistry: ComponentRegistry =
  createMergedRegistry(customRegistry);
