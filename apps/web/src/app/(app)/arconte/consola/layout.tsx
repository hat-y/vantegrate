/**
 * Arconte "Consola" layout (L19): the Sellium chat console in Arconte mode. Keeps the view bar and
 * the list mounted across conversation opens so scroll / filters do not reset; the app gate is the
 * Arconte layout's.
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

export default async function ArconteConsoleLayout({ children }: { children: ReactNode }) {
  return (
    <ChatConsoleShellView mode="arconte" userKey={await currentUserKey()}>
      {children}
    </ChatConsoleShellView>
  );
}
