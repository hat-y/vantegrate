import ChatConsoleShellView from '@/core/modules/chat/components/ChatConsoleShellView';
import ChatInboxEmptyPane from '@/core/modules/chat/pages/ChatInboxEmptyPane';

/**
 * Registry entry of the Arconte "Consola" tab (componentKey `ArconteConsolePage`): the Sellium chat
 * console in Arconte mode (L19). `/arconte/consola` is served by `app/(app)/arconte/consola`, whose
 * layout keeps the list mounted across conversations; this is the same console for a tab that is
 * resolved through the registry.
 */
export default function ArconteConsolePage() {
  return (
    <ChatConsoleShellView mode="arconte">
      <ChatInboxEmptyPane />
    </ChatConsoleShellView>
  );
}
