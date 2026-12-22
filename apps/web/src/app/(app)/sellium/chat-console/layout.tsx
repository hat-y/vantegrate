/**
 * Sellium Chat Console layout — compact console, always on. Keeps the view bar
 * and the list mounted across conversation opens so scroll / filters do not
 * reset. View-bar fold and list width are persisted per user (`userKey`).
 */

import type { ReactNode } from 'react';
import { cookies } from 'next/headers';
import { verifyToken } from '@/core/auth/jwt';
import { assertAppAccessOrRedirect } from '@/core/auth/requireAppAccess';
import ChatConsoleShellView from '@/core/modules/chat/components/ChatConsoleShellView';

async function currentUserKey(): Promise<string | undefined> {
  try {
    const token = (await cookies()).get('vantegrate_session')?.value;
    return token ? (verifyToken(token)?.username ?? undefined) : undefined;
  } catch {
    return undefined;
  }
}

export default async function SelliumChatConsoleLayout({
  children,
}: {
  children: ReactNode;
}) {
  await assertAppAccessOrRedirect('sellium');
  return (
    <ChatConsoleShellView userKey={await currentUserKey()}>
      {children}
    </ChatConsoleShellView>
  );
}
