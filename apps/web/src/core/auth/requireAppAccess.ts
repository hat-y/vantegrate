import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { fetchEffectiveGrants } from '@/core/lib/permissions/fetchEffectiveGrants';
import { effectiveAppAccess } from '@/core/setup/permissions/appAccess';
import { tabPermSegment } from '@/core/setup/permissions/tabCatalog';
import { CustomObjectError } from '@/core/types/customObjects';

export const APP_DENIED_CODE = 'APP_DENIED';
export const APP_DENIED_MESSAGE = 'No tenés acceso a esta aplicación.';

export function appDeniedPath(appName: string): string {
  return `/acceso-denegado?app=${encodeURIComponent(tabPermSegment(appName))}`;
}

/**
 * Map `/api/core/<head>/...` to the app whose visibility gates it, or null if ungated.
 *
 * Only Arconte: Rust requires `app:arconte:visible` for its routes. Data routes
 * (orders, objects, products, customers, categories, chat) are NOT gated by app
 * visibility (S29, Salesforce): Rust decides by object grants / chat tools.
 */
export function appNameForCorePath(
  segments: readonly string[],
): string | null {
  const head = segments[0]?.toLowerCase() ?? '';
  if (!head) return null;
  if (head === 'arconte') return 'arconte';
  return null;
}

const PERMISSIONS_UNAVAILABLE_CODE = 'PERMISSIONS_UNAVAILABLE';

function permissionsUnavailable(): CustomObjectError {
  return new CustomObjectError(
    503,
    PERMISSIONS_UNAVAILABLE_CODE,
    'No se pudieron cargar tus permisos. Intentá de nuevo.',
  );
}

/**
 * Grants of the session, `null` without a session cookie. A /me failure is
 * NOT an empty grant list: 401 stays 401, anything else throws 503
 * (fail-closed, the caller is denied).
 */
async function loadSessionGrants(): Promise<readonly string[] | null> {
  const cookieStore = await cookies();
  const token = cookieStore.get('vantegrate_session')?.value;
  if (!token) return null;
  try {
    return await fetchEffectiveGrants(`vantegrate_session=${token}`);
  } catch (err) {
    if ((err as { status?: number })?.status === 401) {
      throw new CustomObjectError(401, 'UNAUTHORIZED', 'No autorizado.');
    }
    throw permissionsUnavailable();
  }
}

/** API guard: throws 401 / 403 APP_DENIED / 503 when /me is unavailable (fail-closed). */
export async function requireAppAccess(appName: string): Promise<void> {
  const grants = await loadSessionGrants();
  if (grants === null) {
    throw new CustomObjectError(401, 'UNAUTHORIZED', 'No autorizado.');
  }
  if (!effectiveAppAccess(grants, appName)) {
    throw new CustomObjectError(403, APP_DENIED_CODE, APP_DENIED_MESSAGE);
  }
}

/** Page/layout guard: bounce hidden-app deep links off the app URL. */
export async function assertAppAccessOrRedirect(appName: string): Promise<void> {
  const cookieStore = await cookies();
  const token = cookieStore.get('vantegrate_session')?.value;
  if (!token) redirect('/login');
  let grants: readonly string[];
  try {
    grants = await fetchEffectiveGrants(`vantegrate_session=${token}`);
  } catch (err) {
    // Fail-closed: nothing of the app renders. Only a 403 is a denial; a server or
    // network failure reaches the error screen, which offers to retry.
    const status = (err as { status?: number })?.status;
    if (status === 401) redirect('/api/auth/logout');
    if (status === 403) redirect(appDeniedPath(appName));
    throw permissionsUnavailable();
  }
  if (!effectiveAppAccess(grants, appName)) {
    redirect(appDeniedPath(appName));
  }
}
