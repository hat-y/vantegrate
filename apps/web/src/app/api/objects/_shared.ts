import { NextRequest, NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { verifyToken } from '@/core/auth/jwt';

// ---------------------------------------------------------------------------
// Shared helpers for /api/objects and /api/admin/custom-objects BFF proxies.
// Mirrors src/app/api/core/_shared.ts byte-for-byte semantics.
// ---------------------------------------------------------------------------

export type ObjectsBasePath = '/api/objects' | '/api/admin/custom-objects';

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

function upstreamBaseUrl(): string {
  const url = process.env.BACK_URL ?? process.env.BRAVIK_BACK_URL ?? 'http://localhost:3001';
  return url.replace(/\/$/, '');
}

/**
 * Builds the full upstream URL preserving all query params from the incoming request.
 *
 * @param req          The incoming NextRequest (used to copy query string).
 * @param pathSegments Decoded path segments from the catch-all route.
 * @param basePath     One of /api/objects or /api/admin/custom-objects.
 */
export function buildUpstreamUrl(
  req: NextRequest,
  pathSegments: string[],
  basePath: ObjectsBasePath,
): string {
  const base = upstreamBaseUrl();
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
 * GET, POST, PATCH pass through; DELETE is allowed per spec REQ-BFF-OBJ-001
 * (record soft-delete goes through POST, but DELETE is future-compatible).
 */
export function isObjectsPathAllowed(method: string): boolean {
  return method === 'GET' || method === 'POST' || method === 'PATCH' || method === 'DELETE';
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

