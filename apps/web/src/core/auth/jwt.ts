import jwt from 'jsonwebtoken';

/**
 * Lee JWT_SECRET desde el env. NO tiene fallback hardcodeado: si falta,
 * lanzamos error en el arranque en lugar de firmar tokens con un
 * secreto conocido que cualquier dev podría adivinar. El valor tiene
 * que matchear el `JWT_SECRET` del platform backend — sin eso,
 * los tokens que firme el front no serán verificables por el back y
 * viceversa. Ver scripts de deploy del front y del back.
 *
 * El platform backend firma `sub/role_key/displayName` (y `role` como
 * alias). Este módulo expone la forma canónica `role`. Mantenemos un
 * alias temporal `username` y `profile` para no romper consumidores
 * existentes que aún no migraron (admin Oracle pages, dev session endpoint).
 */
function getJwtSecret(): string {
  const secret = process.env.JWT_SECRET;
  if (!secret || secret.length === 0) {
    throw new Error(
      'JWT_SECRET no está configurado en el entorno. El front debe ' +
        'compartir el mismo secret que el platform backend para que los ' +
        'tokens firmados por uno sean verificables por el otro.',
    );
  }
  return secret;
}

/** Canonical session claim shape. */
export type Role = 'admin' | 'user';

export interface SessionClaims {
  /** Username, taken from `sub` for backwards-compatible rendering. */
  username: string;
  /** Role claim. Drives admin-gated navigation and API checks. */
  role: Role;
  /** Display name; falls back to username when absent. */
  displayName: string;
  /** Token expiration as ISO string. */
  expiresAt?: string;
}

/**
 * The decoder itself is `unknown`; coercion happens in
 * `normalizeClaims` below. The platform backend signs `sub/role/displayName`;
 * older tools may emit `username/profile`/`id`. Only call this with claims
 * already verified by `jwt.verify`.
 */

function asRole(value: unknown): Role {
  return value === 'admin' ? 'admin' : 'user';
}

/**
 * Decode a verified JWT payload into the canonical session shape.
 * Returns null if the payload cannot be coerced into a usable session.
 */
export function normalizeClaims(raw: unknown): SessionClaims | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;

  const legacyOrCanonicalUsername =
    typeof r.username === 'string'
      ? r.username
      : typeof r.sub === 'string'
        ? r.sub
        : null;
  if (!legacyOrCanonicalUsername) return null;

  // Platform JWT signs `role_key` (canonical) plus optional `role` alias.
  // Ignoring `role_key` treats admin sessions as `user` → Operate denies edits.
  const role = asRole(r.role ?? r.profile ?? r.role_key);

  const displayName =
    typeof r.displayName === 'string' && r.displayName.length > 0
      ? r.displayName
      : legacyOrCanonicalUsername;

  const exp =
    typeof r.exp === 'number' ? new Date(r.exp * 1000).toISOString() : undefined;

  return { username: legacyOrCanonicalUsername, role, displayName, ...(exp ? { expiresAt: exp } : {}) };
}

export interface JWTPayload extends SessionClaims {
  /** @deprecated legacy id field; do not use. */
  readonly id?: number;
  /** @deprecated legacy profile field; use `role` instead. */
  readonly profile?: Role;
}

/** @deprecated minting tokens here is reserved for the legacy dev endpoint. */
export function signToken(payload: JWTPayload): string {
  // Keep the legacy 24h TTL to avoid breaking the dev /api/dev/session endpoint
  // that still consumes this helper.
  return jwt.sign(
    {
      sub: payload.username,
      role: payload.role,
      displayName: payload.displayName,
      ...(typeof payload.id === 'number' ? { id: payload.id } : {}),
      ...(payload.expiresAt ? { exp: Math.floor(new Date(payload.expiresAt).getTime() / 1000) } : {}),
    },
    getJwtSecret(),
    { expiresIn: '24h' },
  );
}

export function verifyToken(token: string): JWTPayload | null {
  try {
    const decoded = jwt.verify(token, getJwtSecret()) as unknown as Record<string, unknown>;
    const normalized = normalizeClaims(decoded);
    if (!normalized) return null;
    // Keep legacy fields aliased for backwards compatibility with code that
    // still reads `decoded.profile` or `decoded.id`. These aliases are
    // read-only and inferred from the canonical claims where possible.
    const legacy = decoded as Record<string, unknown>;
    return {
      ...normalized,
      ...(typeof legacy.id === 'number' ? { id: legacy.id } : {}),
      profile: normalized.role,
    };
  } catch {
    return null;
  }
}

/**
 * Returns true when the verified JWT claims grant admin access. Used by
 * new code paths that should not import raw `decoded.profile` anymore.
 */
export function hasAdminClaims(claims: SessionClaims | null | undefined): boolean {
  return !!claims && claims.role === 'admin';
}
