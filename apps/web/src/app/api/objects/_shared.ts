import { NextRequest, NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { verifyToken } from '@/core/auth/jwt';
import { resolveBackBaseUrl } from '@/core/lib/backBaseUrl';
import { isProxyMethod } from '@/core/lib/backend/proxy';

// ---------------------------------------------------------------------------
// Shared helpers for /api/objects and /api/admin/custom-objects BFF proxies.
// Mirrors src/app/api/core/_shared.ts byte-for-byte semantics.
// ---------------------------------------------------------------------------

/** Upstream (Rust) mounts; the browser-facing BFF paths drop the `/v1`. */
export type ObjectsBasePath = '/api/v1/objects' | '/api/v1/admin/custom-objects';

/**
 * Verifies the vantegrate_session cookie and returns the raw `Cookie:` header
 * so the caller can forward it verbatim to the upstream (Stage 7B-2 transport).
 *
 * Replaces the legacy `{ ok: true, token }` contract that fed an
 * `Authorization: Bearer` header. The session cookie is the only auth signal
 * the BFF forwards; the refresh cookie is only consumed by the
 * `/api/auth/refresh` route.
 */
export async function authorizeObjectsRequest(): Promise<
  { ok: true; cookieHeader: string } | { ok: false; response: NextResponse }
> {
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
      response: NextResponse.json({ error: 'Token inválido.' }, { status: 401 }),
    };
  }
  return {
    ok: true,
    cookieHeader: `vantegrate_session=${sessionToken}`,
  };
}

/**
 * Builds the full upstream URL preserving all query params from the incoming request.
 *
 * @param req          The incoming NextRequest (used to copy query string).
 * @param pathSegments Decoded path segments from the catch-all route.
 * @param basePath     One of /api/v1/objects or /api/v1/admin/custom-objects.
 */
export function buildUpstreamUrl(
  req: NextRequest,
  pathSegments: string[],
  basePath: ObjectsBasePath,
): string {
  const base = resolveBackBaseUrl();
  const tail = pathSegments.map((s) => encodeURIComponent(s)).join('/');
  const url = new URL(`${base}${basePath}/${tail}`);
  const reqUrl = new URL(req.url);
  reqUrl.searchParams.forEach((value, key) => {
    url.searchParams.set(key, value);
  });
  return url.toString();
}

/**
 * Returns true for supported HTTP methods on the objects proxy.
 * GET, POST, PATCH, PUT and DELETE pass through (PUT/DELETE + If-Match are
 * used by the D33 view routes, ADR-0001).
 */
export function isObjectsPathAllowed(method: string): boolean {
  return isProxyMethod(method);
}

/**
 * Extracts the table API name from the catch-all path segments.
 *
 * For `PATCH /api/objects/Customer/records/rec-123`, the segments
 * after `/api/objects/` are `['Customer', 'records', 'rec-123']`; this
 * helper returns the first segment (`Customer`).
 *
 * Throws `Error` on empty / malformed paths so the handler chain fails
 * closed (the caller converts the throw to HTTP 400).
 */
export function resolveApiNameFromPath(pathSegments: string[]): string {
  if (!Array.isArray(pathSegments) || pathSegments.length === 0) {
    throw new Error('resolveApiNameFromPath: empty path segments');
  }
  const apiName = pathSegments[0];
  if (!apiName || typeof apiName !== 'string' || apiName.length === 0) {
    throw new Error('resolveApiNameFromPath: missing apiName segment');
  }
  return apiName;
}

