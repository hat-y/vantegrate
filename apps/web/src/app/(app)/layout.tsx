import React from 'react';
import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { canManageSetup, canUseVantios, fetchMe, redirectWithoutSession } from '@/core/auth/me';
import { passwordChangeRedirect } from '@/core/auth/passwordGate';
import AppShell from './AppShell';
import { TabsIntegration } from '@/core/components/ui/TabsIntegration';
import { buildId } from '@/core/version/buildId';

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

  // A temporary (provisioned) password must be replaced first (S29): every page of the app
  // goes to the change page, except the page itself. The backend refuses the API anyway.
  const gate = passwordChangeRedirect(
    me.user.mustChangePassword,
    (await headers()).get('x-vantegrate-path'),
  );
  if (gate) redirect(gate);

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
        permissionSetLabel={me.user.permissionSetLabel ?? null}
        canManageSetup={manageSetup}
        vantios={canUseVantios(me)}
        actingAsName={me.actingAs?.userDisplayName ?? null}
        photoUrl={me.user.photoUrl ?? null}
        buildId={buildId()}
      >
        {children}
      </AppShell>
    </TabsIntegration>
  );
}
