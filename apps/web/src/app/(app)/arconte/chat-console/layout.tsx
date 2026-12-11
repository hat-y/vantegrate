/**
 * Arconte chat console — the same compact frame as Sellium. The list stays
 * mounted across conversation opens.
 */

import type { ReactNode } from 'react';
import { cookies } from 'next/headers';
import { verifyToken } from '@/core/auth/jwt';
import ChatConsoleShellView from '@/core/modules/chat/components/ChatConsoleShellView';

async function currentUserKey(): Promise<string | undefined> {
  try {
    const token = (await cookies()).get('vantegrate_session')?.value;
    return token ? (verifyToken(token)?.username ?? undefined) : undefined;
  } catch {
    return undefined;
  }
}

export default async function ArconteChatConsoleLayout({
  children,
}: {
  children: ReactNode;
}) {
  return (
    <ChatConsoleShellView userKey={await currentUserKey()}>
      {children}
    </ChatConsoleShellView>
  );
}
