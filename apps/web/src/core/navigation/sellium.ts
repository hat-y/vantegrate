import { createNavApp } from '@/core/navigation/createNavApp';
import { CHAT_TOOL } from '@/core/modules/chat/lib/chatToolGate';

/**
 * Sellium navigation data.
 *
 * Sellium owns CRM + Chat Console: Panel, Chat Console, customers, products,
 * categories, and orders. CRM object routes live under `/sellium/<slug>`
 * (EntityScreen).
 */
export const SELLIUM_NAV = createNavApp({
  id: 'sellium',
  label: 'Sellium',
  icon: 'chat_bubble',
  tabs: [
    {
      id: 'panel',
      label: 'Panel',
      slug: 'panel',
      componentKey: 'SelliumPanelPage',
    },
    {
      id: 'chat-console',
      label: 'Consola de chat',
      slug: 'chat-console',
      componentKey: 'SelliumChatConsolePage',
      requiredPermission: CHAT_TOOL.read,
    },
    {
      id: 'customers',
      label: 'Clientes',
      slug: 'customers',
      componentKey: 'CustomerPage',
      requiredPermission: 'customers:read',
    },
    {
      id: 'products',
      label: 'Productos',
      slug: 'products',
      componentKey: 'ProductPage',
      requiredPermission: 'products:read',
    },
    {
      id: 'categories',
      label: 'Categorías',
      slug: 'categories',
      componentKey: 'CategoryPage',
      requiredPermission: 'categories:read',
    },
    {
      id: 'orders',
      label: 'Pedidos',
      slug: 'orders',
      componentKey: 'OrderPage',
      requiredPermission: 'orders:read',
    },
  ],
});
