'use client';

import { useCallback } from 'react';
import { useTabs } from '../useTabs';

export interface LogoutCleanupHandlers {

  onCleanupTrigger: () => void;
}

export function useLogoutCleanup(): LogoutCleanupHandlers {
  const { clear } = useTabs();
  return { onCleanupTrigger: useCallback(() => clear(), [clear]) };
}

/**
 * Module-level single-flight for `POST /api/auth/refresh`. Every
 * invocation of the patched fetch shares this promise so concurrent
 * 401s do not stampede the refresh endpoint — the first one to arrive
 * issues the refresh, the rest await the same outcome.
 *
 * Resolves to `true` when the refresh returns a 2xx, `false` for any
 * non-2xx (401/403/5xx) or thrown error. The `.finally` clears the
 * slot so the next 401 cycle can refresh again.
 */
let inFlightRefresh: Promise<boolean> | null = null;

function extractUrl(input: RequestInfo | URL): string {
  return typeof input === 'string'
    ? input
    : input instanceof URL
      ? input.toString()
      : input.url;
}

/**
 * A 401 is refreshable when:
 *   - the URL lives under `/api/`, AND
 *   - it is NOT one of the auth endpoints that own their own session
 *     semantics:
 *       * /api/auth/login  → wrong password; no refresh will help.
 *       * /api/auth/refresh → refresh itself failed; treat as hard expiry.
 *       * /api/auth/logout → already on the way out; nothing to refresh.
 *
 * Absolute URLs (cross-origin) and non-`/api/*` paths skip refresh.
 */
function isRefreshableApiUrl(url: string): boolean {
  if (!url.startsWith('/api/')) return false;
  if (url.startsWith('/api/auth/')) return false;
  return true;
}

/**
 * Install the transparent session-refresh interceptor.
 *
 * Behavior of the patched global `fetch`:
 *
 *   1. Call `originalFetch(input, init)`.
 *   2. If the response is anything other than 401, return it unchanged.
 *   3. If the URL is not a refreshable `/api/*` path, return the 401
 *      unchanged — login 401s, cross-origin 401s, and non-API 401s all
 *      pass through verbatim.
 *   4. Single-flight `POST /api/auth/refresh` (cookies included). All
 *      concurrent 401s await the same promise.
 *   5. If the refresh returned 2xx → retry the original request exactly
 *      once using `originalFetch` (NOT `patched`, to avoid recursion),
 *      passing `init` through unchanged so POST/PATCH bodies and the
 *      AbortSignal replay verbatim.
 *   6. If the refresh failed (401/403/5xx or threw) → invoke
 *      `onSessionExpired()` so the caller can clear its tab store, then
 *      hard-navigate to `/login` (the user lands on the login page with
 *      no stale UI). Return the original 401 to the caller.
 *
 * @param onSessionExpired  Called when refresh fails. The AppShell wires
 *                          this to `tabs.clear()` so the next user does
 *                          not inherit the previous user's tab layout.
 * @param originalFetch     Test seam: lets tests inject a mock fetch and
 *                          avoids capturing the patched fetch as the
 *                          "real" one if a caller re-installs.
 * @returns A detach function that restores the previous global `fetch`.
 */
export function installJwt401Interceptor(
  onSessionExpired: () => void,
  originalFetch: typeof fetch = fetch,
): () => void {
  function patched(
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> {
    return originalFetch(input, init).then(async (response) => {
      const url = extractUrl(input);

      if (response.status !== 401) return response;
      if (!isRefreshableApiUrl(url)) return response;

      // Single-flight the refresh. The assignment is synchronous within
      // this microtask, so the first 401 to enter this branch owns the
      // refresh promise and every concurrent 401 awaits the same one.
      if (!inFlightRefresh) {
        inFlightRefresh = (async (): Promise<boolean> => {
          try {
            const refreshResponse = await originalFetch('/api/auth/refresh', {
              method: 'POST',
              // The refresh cookie is HttpOnly + SameSite=Lax (or
              // Strict). `include` is harmless on same-origin requests
              // and required if the BFF ever serves a cross-origin
              // tenant (defense in depth for future deploys).
              credentials: 'include',
            });
            return refreshResponse.ok;
          } catch {
            // Network error / abort / CORS — treat as a hard session
            // expiry; the caller will redirect to /login.
            return false;
          }
        })().finally(() => {
          inFlightRefresh = null;
        });
      }

      const refreshOk = await inFlightRefresh;

      if (!refreshOk) {
        onSessionExpired();
        if (typeof window !== 'undefined') {
          // Hard navigation on purpose: a SPA push would keep the
          // client bundle loaded and could re-emit stale UI from the
          // tab store the caller just cleared. This matches the
          // `useLogout` flow.
          window.location.href = '/login';
        }
        return response;
      }

      // Refresh succeeded — replay the original request exactly once.
      // Reusing `init` preserves the body, headers, credentials, and
      // AbortSignal. We deliberately route through `originalFetch` so
      // the retry bypasses the interceptor (no risk of recursion on a
      // retry that also returns 401 — that 401 propagates verbatim).
      return originalFetch(input, init);
    });
  }
  // Replace global fetch. This is a coarse but pragmatic approach.
  const previousFetch = (globalThis as { fetch?: typeof fetch }).fetch;
  (globalThis as unknown as { fetch: typeof fetch }).fetch =
    patched as unknown as typeof fetch;
  return () => {
    (globalThis as unknown as { fetch?: typeof fetch }).fetch =
      (previousFetch ?? originalFetch) as typeof fetch;
  };
}