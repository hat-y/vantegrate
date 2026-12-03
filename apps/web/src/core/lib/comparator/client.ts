/**
 * comparatorClient — RSC-side wrapper around `comparatorBackend`.
 *
 * Why a separate file:
 *   `comparatorBackend.ts` is the generic upstream transport used by the
 *   `/api/comparator/*` proxy route. `comparatorClient.ts` is a thin facade
 *   that RSC pages can call directly to prefetch history (e.g. to render
 *   past runs alongside the live state).
 *
 * Both files share `'server-only'` so neither can leak into the client
 * bundle. The cookie-reading path is identical, but `comparatorClient`
 * surfaces only the typed queries the UI might want from RSC.
 *
 * Currently the ComparatorPage is fully client-side (history is fetched
 * on demand via `fetch('/api/comparator/runs')`), so this helper is
 * unused at runtime but kept here for future RSC-prefetch opportunities
 * (e.g. streaming the initial history into the page).
 */

import 'server-only';
import { upstream } from '@/core/lib/comparator/backend';

export const comparatorClient = {
  listCandidates: () => upstream.listCandidates(),
  listJudges: () => upstream.listJudges(),
  listRuns: (params: Parameters<typeof upstream.listRuns>[0] = {}) => upstream.listRuns(params),
  getRun: (runId: string) => upstream.getRun(runId),
};