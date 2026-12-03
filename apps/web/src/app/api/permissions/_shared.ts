import 'server-only';
import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { verifyToken } from '@/core/auth/jwt';

import type { Capability, CapabilityMap } from '@/custom/lib/permissions/types';

const ALLOWED_CAPABILITIES: ReadonlySet<Capability> = new Set<Capability>([
  'read',
  'create',
  'edit',
  'delete',
]);

function isCapability(value: string): value is Capability {
  return ALLOWED_CAPABILITIES.has(value as Capability);
}

function upstreamBaseUrl(): string {
  const url = process.env.BACK_URL ?? process.env.BRAVIK_BACK_URL ?? 'http://localhost:3001';
  return url.replace(/\/$/, '');
}

export type AuthorizeResult =
  | { ok: true; cookieHeader: string }
  | { ok: false; response: NextResponse };

/**
 * Mirrors `authorizeObjectsRequest` and `authorizeCoreRequest`:
 * validates the session cookie and returns the raw `Cookie:` header so the
 * caller can forward it verbatim to the upstream (Stage 7B-2 transport).
 *
 * Replaces the legacy `{ ok: true, token }` contract that fed an
 * `Authorization: Bearer` header. The session cookie is the only auth signal
 * the BFF forwards; the refresh cookie is only consumed by the
 * `/api/auth/refresh` route.
 */
export async function authorizePermissionsRequest(): Promise<AuthorizeResult> {
  const cookieStore = await cookies();
  const sessionToken = cookieStore.get('vantegrate_session')?.value;
  if (!sessionToken) {
    return {
      ok: false,
      response: NextResponse.json({ error: 'No autorizado.' }, { status: 401 }),
    };
  }
  const decoded = verifyToken(sessionToken);
  if (!decoded) {
    return {
      ok: false,
      response: NextResponse.json({ error: 'Token invalido.' }, { status: 401 }),
    };
  }
  return {
    ok: true,
    cookieHeader: `vantegrate_session=${sessionToken}`,
  };
}

/**
 * Pure function: calls the upstream BFF endpoint for the given
 * profile and returns the parsed CapabilityMap. Throws an Error
 * with a `.status` property on non-2xx responses so callers can
 * distinguish 404 (no override) from 5xx (real failure).
 */
export async function resolvePermissionsFromUpstream(
  profile: string,
): Promise<CapabilityMap> {
  const url = `${upstreamBaseUrl()}/api/permissions/${encodeURIComponent(profile)}`;

  let res: Response;
  try {
    res = await fetch(url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      cache: 'no-store',
    });
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    throw Object.assign(new Error(`upstream fetch failed: ${reason}`), {
      status: 0,
    });
  }

  if (!res.ok) {
    // Attach upstream `code` when present so callers can distinguish
    // "route not deployed" (ROUTE_NOT_FOUND → seed) from a semantic
    // 404 "no override for this profile" (empty map).
    let code: string | undefined;
    try {
      const errBody = (await res.json()) as { code?: unknown };
      if (typeof errBody?.code === 'string') code = errBody.code;
    } catch {
      // ignore non-JSON error bodies
    }
    throw Object.assign(new Error(`upstream returned ${res.status}`), {
      status: res.status,
      code,
    });
  }

  const body = await res.json();
  // Defensive parse: convert any-array form into a Set<Capability>
  // so callers get a stable in-memory shape.
  const result: CapabilityMap = {};
  if (body && typeof body === 'object' && body.capabilities) {
    for (const [apiName, rawCaps] of Object.entries(body.capabilities as Record<string, string[]>)) {
      const set = new Set<Capability>();
      for (const raw of rawCaps ?? []) {
        if (isCapability(raw)) set.add(raw);
      }
      result[apiName] = set;
    }
  }
  return result;
}

