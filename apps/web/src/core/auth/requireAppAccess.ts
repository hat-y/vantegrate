import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { fetchEffectiveGrants } from '@/custom/lib/permissions/fetchEffectiveGrants';
import { effectiveAppAccess } from '@/core/setup/permissions/appAccess';
import { tabPermSegment } from '@/core/setup/permissions/tabCatalog';
import { CustomObjectError } from '@/custom/types/customObjects';

export const APP_DENIED_CODE = 'APP_DENIED';
export const APP_DENIED_MESSAGE = 'No tenés acceso a esta aplicación.';

const SELLIUM_CORE_HEADS = new Set([
  'orders',
  'objects',
  'products',
  'customers',
  'categories',
  'chat',
]);

export function appDeniedPath(appName: string): string {
  return `/acceso-denegado?app=${encodeURIComponent(tabPermSegment(appName))}`;
}

/** Map `/api/core/<head>/...` to a Vantegrate App, or null if ungated. */
export function appNameForCorePath(
  segments: readonly string[],
): string | null {
  const head = segments[0]?.toLowerCase() ?? '';
  if (!head) return null;
  if (SELLIUM_CORE_HEADS.has(head)) return 'sellium';
  if (head === 'arconte') return 'arconte';
  return null;
}

async function loadSessionGrants(): Promise<readonly string[] | null> {
  const cookieStore = await cookies();
  const token = cookieStore.get('vantegrate_session')?.value;
  if (!token) return null;
  try {
    return await fetchEffectiveGrants(`vantegrate_session=${token}`);
  } catch {
    return [];
  }
}

/** API guard: throws 401 / 403 APP_DENIED. Empty grants fail-open. */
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
  let grants: readonly string[] = [];
  try {
    grants = await fetchEffectiveGrants(`vantegrate_session=${token}`);
  } catch {
    return;
  }
  if (!effectiveAppAccess(grants, appName)) {
    redirect(appDeniedPath(appName));
  }
}
