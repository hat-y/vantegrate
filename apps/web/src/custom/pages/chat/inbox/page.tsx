/**
 * ChatInboxPage — registry entry for Sellium Chat Console list.
 *
 * Under `/sellium/chat-console`, the layout owns the sidebar via
 * ChatConsoleShell; this page is only the empty right pane.
 * When resolved outside that layout (legacy), it still mounts a shell.
 */

import ChatConsoleShell from '@/custom/pages/chat/ChatConsoleShell';
import ChatInboxEmptyPane from '@/custom/pages/chat/ChatInboxEmptyPane';

export default function ChatInboxPage() {
  return (
    <ChatConsoleShell>
      <ChatInboxEmptyPane />
    </ChatConsoleShell>
  );
}
