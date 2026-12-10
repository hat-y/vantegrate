/**
 * SelliumChatConsolePage — registry key for the Sellium Chat Console tab.
 *
 * Under the literal `/sellium/chat-console` route, layout owns the shell.
 * This registry entry still mounts ChatInboxPage (shell + empty pane) for
 * any resolution path that does not use that layout.
 */

export { default } from '@/core/modules/chat/pages/inbox/page';
