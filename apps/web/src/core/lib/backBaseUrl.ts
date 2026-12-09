/**
 * `backBaseUrl` — single source of truth for resolving the bravik-back
 * base URL from environment variables.
 *
 * The convention across the front is: **the code owns the `/api`
 * prefix.** Every URL builder (`backServerFetch`, `chatClient`, the
 * `/api/auth/*` BFF, the `/api/comparator/*` and `/api/core/*` BFF
 * proxies, `core/lib/comparator/backend.ts`) appends `/api/<route>` to
 * the base returned here. The env var must therefore be host-only, e.g.
 * `http://platform-backend-1:3000`, NOT `http://.../api`.
 *
 * Defense in depth: because production operators have historically
 * misconfigured the env var with a trailing `/api` (which produced
 * `/api/api/...` and 404s on every protected route), this helper strips
 * a trailing `/api` (or `/api/`) segment before returning.
 *
 * Resolution order:
 *   1. explicit override (caller may pass one, e.g. tests).
 *   2. `BACK_URL` (canonical), then the legacy aliases `BRAVIK_BACK_URL`
 *      and `CHAT_BACKEND_URL`, first non-empty wins.
 *   3. fallback (caller-provided, defaults to `http://localhost:3001`).
 *
 * This is the ONLY place that reads those env vars. Never copy the chain.
 */

const DEFAULT_FALLBACK = 'http://localhost:3001';

export interface ResolveBackBaseUrlOptions {
  /** Explicit override; useful for tests. */
  override?: string | null;
  /** Fallback when no env var is set. Defaults to `:3001`. */
  fallback?: string;
}

/**
 * Normalize a raw base URL to the host-only shape the URL builders
 * expect. Trims trailing slashes and strips a trailing `/api` segment
 * so an env like `http://backend:3000/api` yields `http://backend:3000`.
 */
export function normalizeBackBaseUrl(raw: string): string {
  return raw
    .replace(/\/+$/, '')          // trim trailing slashes
    .replace(/\/api$/i, '');      // strip trailing /api (case-insensitive)
}

/**
 * Resolve the effective bravik-back base URL from the environment,
 * applying the normalization above. Returns a host-only URL with no
 * trailing slash and no `/api` suffix — every caller then appends its
 * own `/api/<route>` path.
 */
export function resolveBackBaseUrl(options: ResolveBackBaseUrlOptions = {}): string {
  const fallback = options.fallback ?? DEFAULT_FALLBACK;
  const override = options.override ?? undefined;
  const raw =
    override ??
    [process.env.BACK_URL, process.env.BRAVIK_BACK_URL, process.env.CHAT_BACKEND_URL].find(
      (v) => v !== undefined && v.length > 0,
    );
  return normalizeBackBaseUrl(raw && raw.length > 0 ? raw : fallback);
}
