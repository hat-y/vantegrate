import React from 'react';
import { redirect } from 'next/navigation';
import { cookies } from 'next/headers';
import { verifyToken } from '@/core/auth/jwt';
import AppShell from './AppShell';
import { TabsIntegration } from '@/core/components/ui/TabsIntegration';

export default async function AppLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const cookieStore = await cookies();
  const sessionToken = cookieStore.get('vantegrate_session')?.value;

  if (!sessionToken) {
    redirect('/login');
  }

  const decoded = verifyToken(sessionToken);
  if (!decoded) {
    // Route via the logout endpoint so the stale cookie is cleared before
    // the browser lands on `/login`. Redirecting straight to `/login`
    // would let the middleware see the still-present cookie and bounce
    // back to `/sellium/chat-console`, producing an infinite redirect
    // loop. Server Components cannot mutate cookies in Next 15+, so the
    // clear must happen in the Route Handler response.
    redirect('/api/auth/logout');
  }

  return (
    <TabsIntegration>
      <AppShell
        username={decoded.displayName || decoded.username || ''}
        profile={decoded.profile ?? ''}
      >
        {children}
      </AppShell>
    </TabsIntegration>
  );
}
