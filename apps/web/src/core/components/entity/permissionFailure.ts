import { cookies } from 'next/headers';
import { fetchEffectiveGrants } from '@/core/lib/permissions/fetchEffectiveGrants';

/**
 * The permission resolver denies when it cannot read the grants. Call this after a denial: it
 * answers what to say when the reason was a failed read, and `null` when the refusal is real.
 * It never grants anything.
 */
export async function permissionFailure(): Promise<string | null> {
  let token: string | undefined;
  try {
    token = (await cookies()).get('vantegrate_session')?.value;
  } catch {
    return null;
  }
  if (!token) return null;
  try {
    await fetchEffectiveGrants(`vantegrate_session=${token}`);
    return null;
  } catch (err) {
    const status = (err as { status?: number })?.status;
    if (status === 403) return null;
    return status === 401
      ? 'Tu sesión venció. Iniciá sesión de nuevo.'
      : 'No se pudieron cargar tus permisos. Intentá de nuevo.';
  }
}
