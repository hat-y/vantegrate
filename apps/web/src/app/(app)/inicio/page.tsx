import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { canManageSetup, fetchMe } from '@/core/auth/me';
import { resolveCustomNavigation } from '@/core/navigation/serverNavigation';
import { LAST_APP_COOKIE, resolveLanding } from '@/core/navigation/landing';
import { SinAplicaciones } from './SinAplicaciones';

/**
 * The single landing decision (ui-espanol-inicio S6/S7/S10): last app used (if still visible),
 * else the group default app from /me, else the first visible app, else "sin aplicaciones".
 * Everything that used to go to /dashboard (login, "/", password change, fallbacks) comes here.
 */
export default async function InicioPage() {
  const me = await fetchMe();
  // A failed read is not «sin aplicaciones»: the error screen offers to retry.
  if (me.kind === 'error') throw new Error('No se pudo cargar tu sesión.');
  const apps = await resolveCustomNavigation('user');
  const raw = (await cookies()).get(LAST_APP_COOKIE)?.value;
  let lastApp: string | null = null;
  if (raw) {
    try {
      lastApp = decodeURIComponent(raw);
    } catch {
      lastApp = null;
    }
  }

  const href = resolveLanding({
    apps,
    lastApp,
    defaultAppSlug: me.kind === 'ok' ? me.defaultAppSlug : null,
  });
  if (href) redirect(href);

  return <SinAplicaciones canManageSetup={canManageSetup(me)} />;
}
