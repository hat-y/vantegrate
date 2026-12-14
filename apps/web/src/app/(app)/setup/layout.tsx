import { redirect } from 'next/navigation';
import { setupSectionsFor } from '@/core/setup/sections';
import { SetupShell } from '@/core/setup/components/SetupShell';
import { canManageSetup, fetchMe, redirectWithoutSession } from '@/core/auth/me';

/**
 * Shared Setup chrome for every /setup route — including item detail —
 * so Administración → User stays on screen while editing conjuntos de permisos.
 *
 * Gate (S23): only users holding `setup:manage` in GET /api/v1/auth/me see
 * Setup. Fail-closed: a /me that errors or is malformed counts as "no".
 */
export default async function SetupLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const me = await fetchMe();
  if (me.kind === 'no-session' || me.kind === 'rejected') {
    await redirectWithoutSession(me);
  }
  if (!canManageSetup(me)) redirect('/inicio');
  const modules = me.kind === 'ok' ? me.modules : [];
  const permissions = me.kind === 'ok' ? me.user.permissions : [];
  return (
    <SetupShell sections={setupSectionsFor(modules, permissions)}>{children}</SetupShell>
  );
}
