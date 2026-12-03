/**
 * Sellium Chat Console layout — keeps the inbox sidebar mounted across
 * conversation opens so list scroll / filters do not reset.
 */

import type { ReactNode } from 'react';
import ChatConsoleShell from '@/custom/pages/chat/ChatConsoleShell';

export default function SelliumChatConsoleLayout({
  children,
}: {
  children: ReactNode;
}) {
  return <ChatConsoleShell>{children}</ChatConsoleShell>;
}
