import { createNavApp } from '@/core/navigation/createNavApp';
import { CHAT_TOOL } from '@/core/modules/chat/lib/chatToolGate';

/**
 * Arconte app tile + Procesar tab.
 *
 * `process:read` / `process:run` are the intended REQUIRED_PERMISSION keys
 * (see featureCatalog + setup-console-features brief), but bravik-back must
 * seed them first — otherwise role PUT returns UNKNOWN_PERMISSION and the
 * launcher would hide the whole app. Gate on seeded keys when the backend
 * catalog includes them; until then leave the tab ungated so Aplicaciones
 * still shows Arconte.
 */
export const ARCONTE_NAV = createNavApp({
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
    {
      id: 'chat-console',
      label: 'Consola de chat',
      slug: 'chat-console',
      componentKey: 'SelliumChatConsolePage',
      requiredPermission: CHAT_TOOL.read,
    },
  ],
});
