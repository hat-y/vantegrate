import { verifyToken } from '@/core/auth/jwt';
import type { NavProfile } from '@/core/navigation/types';
import { capabilitiesFromGrants } from './capabilitiesFromGrants';
import { fetchEffectiveGrants } from './fetchEffectiveGrants';
import type { Capability, ResolvedTablePermissions } from './types';

const DEFAULT_PROFILE: NavProfile = 'user';

function deny(
  apiName: string,
  profile: NavProfile = DEFAULT_PROFILE,
): ResolvedTablePermissions {
  return {
    apiName,
    canRead: false,
    canCreate: false,
    canEdit: false,
    canDelete: false,
    profile,
    grants: [],
  };
}

function capabilitiesToBooleans(
  apiName: string,
  capabilities: Set<Capability>,
  profile: NavProfile,
  grants: readonly string[],
): ResolvedTablePermissions {
  return {
    apiName,
    canRead: capabilities.has('read'),
    canCreate: capabilities.has('create'),
    canEdit: capabilities.has('edit'),
    canDelete: capabilities.has('delete'),
    profile,
    grants,
  };
}

/**
 * Resolve table-level CRUD from effective RBAC grants (`/api/auth/me`).
 *
 * Profiles vs permission sets stay separate: this only reads the union
 * the back already computes. Each object is gated by its own
 * `resource:read|write|delete` keys (Customer → customers:*, …).
 *
 * Never throws — every failure path returns all-false.
 */
export async function resolveTablePermissions(input: {
  apiName: string;
  cookies?: () => Promise<ReadonlyMap<string, { value: string }>>;
}): Promise<ResolvedTablePermissions> {
  const { apiName } = input;

  try {
    const getCookies =
      input.cookies ??
      (async (): Promise<ReadonlyMap<string, { value: string }>> => {
        const { cookies: nextCookies } = await import('next/headers');
        const requestCookies = await nextCookies();
        const adapted = new Map<string, { value: string }>();
        const session = requestCookies.get('vantegrate_session');
        if (session) adapted.set('vantegrate_session', session);
        return adapted;
      });

    const cookieMap = await getCookies();
    const sessionCookie = cookieMap.get('vantegrate_session');
    if (!sessionCookie) return deny(apiName);

    const token = sessionCookie.value;
    const claims = verifyToken(token);
    if (!claims) return deny(apiName);

    const profile = claims.role as NavProfile;
    const grants = await fetchEffectiveGrants(`vantegrate_session=${token}`);
    const capabilities = capabilitiesFromGrants(apiName, grants);
    if (capabilities.size === 0) return deny(apiName, profile);

    return capabilitiesToBooleans(apiName, capabilities, profile, grants);
  } catch {
    return deny(apiName);
  }
}
