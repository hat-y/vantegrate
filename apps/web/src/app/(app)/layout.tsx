import React from 'react';
import { canManageSetup, fetchMe, redirectWithoutSession } from '@/core/auth/me';
import AppShell from './AppShell';
import { TabsIntegration } from '@/core/components/ui/TabsIntegration';

export default async function AppLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  // The Rust API is the only authority (GET /api/v1/auth/me): no JWT is
  // decoded here. No cookie -> /login; a refused session -> one refresh round
  // trip, else logout (the route handler clears the cookies, which breaks the
  // loop with the middleware).
  const me = await fetchMe();
  if (me.kind === 'no-session' || me.kind === 'rejected') {
    await redirectWithoutSession(me);
  }
  if (me.kind !== 'ok') {
    // Fail-closed: without a readable /me nothing of the app is rendered.
    throw new Error('No se pudo cargar tu sesión. Intentá de nuevo en unos minutos.');
  }

  // The Setup entries show for `setup:manage` (S23), never for the role key
  // or the profile label. A role key of `admin` without the permission must
  // not open them either, so it is shown as a plain user.
  const manageSetup = canManageSetup(me);
  const roleKey = me.user.role_key ?? '';
  const profile = manageSetup
    ? 'admin'
    : roleKey.trim().toLowerCase() === 'admin'
      ? 'user'
      : roleKey;

  return (
    <TabsIntegration>
      <AppShell
        username={me.user.displayName || me.user.email}
        profile={profile}
        canManageSetup={manageSetup}
      >
        {children}
      </AppShell>
    </TabsIntegration>
  );
}
