import ChatConsoleShellView from '@/core/modules/chat/components/ChatConsoleShellView';
import ChatInboxEmptyPane from '@/core/modules/chat/pages/ChatInboxEmptyPane';

/**
 * Registry entry of the Arconte "Consola" tab (componentKey `ArconteConsolePage`): the Sellium chat
 * console. `/arconte/consola` is served by `app/(app)/arconte/consola`, whose layout keeps the list
 * mounted across conversations; this is that same console for a tab resolved through the registry.
 */
export default function ArconteConsolePage() {
  return (
    <ChatConsoleShellView basePath="/arconte/consola">
      <ChatInboxEmptyPane />
    </ChatConsoleShellView>
  );
}
