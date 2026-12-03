'use client';

import { useCallback } from 'react';
import { useTabs } from '@/core/tabs/useTabs';

/**
 * Logout orchestration shared by every entry point in the app
 * (header avatar, suite bar dropdown, future "Lock session" action).
 *
 * Steps (order matters):
 *   1. Clear the workspace tab store so the next user doesn't see the
 *      previous user's tabs.
 *   2. POST /api/auth/logout to invalidate the server-side cookie.
 *   3. Hard-navigate to /login. We use `window.location.href` instead
 *      of `router.push` on purpose: a SPA navigation would keep the
 *      client bundle loaded and could re-emit the old tab state from
 *      the cleared store.
 *
 * Failures in step 2 are swallowed — clearing the tab store locally
 * is the more important cleanup, and the user has to leave this page
 * either way.
 */
export function useLogout(): () => Promise<void> {
  const tabs = useTabs();

  return useCallback(async () => {
    tabs.clear();
    try {
      await fetch('/api/auth/logout', { method: 'POST' });
    } catch {
      // Tab clear already ran; navigation away is the priority.
    }
    window.location.href = '/login';
  }, [tabs]);
}
