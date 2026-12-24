'use client';

// ---------------------------------------------------------------------------
// useViewPreferences.ts — client hook that auto-saves list view state to the
// backend (PR3b WU-6).
//
// Responsibilities (design #748 §5 + §8):
//   • Subscribe to URL changes (`?filter[…]`, `?fields=`, `?sort=`, `?limit/`,
//     `?pageSize=`, `?q=`).
//   • Debounce 500 ms; coalesce rapid edits.
//   • If `viewId` is null (server didn't find a default view), POST with
//     isDefault:true on the FIRST user action.
//   • Otherwise, PATCH with `If-Match: "<cached version>"` (strong ETag).
//   • 412 PRECONDITION_FAILED: re-GET the view and retry the PATCH ONCE with
//     the fresh version; a second 412 surfaces a Spanish message (no loop).
//   • 409 VIEW_LIMIT_REACHED (100 views per user/object): Spanish message.
//   • Surface 403 (VIEW_PREFERENCE_FORBIDDEN) as a banner + retry.
//
// The hook returns the save status, the (live) viewId/version cache, and a
// retry function. ViewIndicator.tsx consumes the status.
//
// REQ-FE-VIEW-001..005.
// REQ-GEN-009: the hook is metadata-driven; no branching by objectKey.
// ---------------------------------------------------------------------------

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import {
  parseColumns,
  parseFilters,
  parseSort,
} from '@/core/lib/registry/useListViewState';
import { BackendError, NETWORK_COPY, parseProblem, userMessage } from '@/core/lib/errors/userError';
import { toViewFilterTree, sameFilterTrees } from '@/core/lib/filterLogic';
import { filtersToTree, viewEtag } from '@/core/types/viewPreferences';
import {
  type CreateViewPreferenceInput,
  type PatchViewPreferenceInput,
  type ViewPreferenceDTO,
  type ViewSaveStatus,
  type ViewBanner,
  type SortKeyDTO,
} from '@/core/types/viewPreferences';

const DEBOUNCE_MS = 500;
const SAVED_HOLD_MS = 2000;

export const VIEW_CONFLICT_MESSAGE =
  'Otra persona cambió esta vista. Recargá la página para ver los cambios e intentá de nuevo.';
export const VIEW_LIMIT_MESSAGE =
  'Llegaste al límite de 100 vistas guardadas para este objeto. Eliminá alguna para guardar una nueva.';

export interface UseViewPreferencesProps {
  /** Stored-form apiName (REQ-CONV-001). */
  apiName: string;
  /** Server-resolved view id; null when the user has no default view yet. */
  initialViewId: string | null;
  /** Server-resolved view `version`; sent as `If-Match: "<version>"`. Falls
   *  back to `baselineView.version` when omitted. */
  initialViewVersion?: number | null;
  /** @deprecated Rust views have no timestamp precondition; ignored. */
  initialViewUpdatedAt?: string | null;
  /** Server-resolved default view (used to compute the initial PATCH body
   *  diff). Optional — when omitted, the hook treats every URL change as a
   *  change. */
  baselineView?: ViewPreferenceDTO | null;
}

export interface UseViewPreferencesResult {
  /** Reflects the auto-save state machine. */
  status: ViewSaveStatus;
  /** Sticky banner variants (REQ-FE-VIEW-005). */
  banner: ViewBanner | null;
  /** Last error message (raw `CustomObjectError.message`). */
  errorMessage: string | null;
  /** Live viewId; updated after a successful POST/PATCH. */
  viewId: string | null;
  /** Live version; updated after a successful POST/PATCH. */
  viewVersion: number | null;
  /** Manually retry the last save attempt (used by the indicator's Reintentar). */
  retry: () => void;
  /** True when a save is queued or in flight. Used by tests; ViewIndicator
   *  should consume `status` instead. */
  isSaving: boolean;
}

interface SavePayload {
  view: ViewPreferenceDTO | null;
  isCreate: boolean;
  body: CreateViewPreferenceInput | PatchViewPreferenceInput;
}

/**
 * Hook entry point. The hook is intentionally side-effect-only on URL
 * changes — no public write methods (the URL is the source of truth).
 */
export function useViewPreferences(
  props: UseViewPreferencesProps,
): UseViewPreferencesResult {
  const sp = useSearchParams();
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const savedHoldRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inFlightRef = useRef<boolean>(false);
  const queuedRef = useRef<boolean>(false);
  const lastPayloadRef = useRef<SavePayload | null>(null);

  const [viewId, setViewId] = useState<string | null>(props.initialViewId);
  const initialVersion = props.initialViewVersion ?? props.baselineView?.version ?? null;
  const [viewVersion, setViewVersion] = useState<number | null>(initialVersion);
  const [status, setStatus] = useState<ViewSaveStatus>('idle');
  const [banner, setBanner] = useState<ViewBanner | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // Reset cached view when apiName changes (per-object view scope).
  // The page resolved another view (navigation): start over from it. State is adjusted while
  // rendering; only the ref, which render must not write, waits for the commit.
  const resolved = `${props.apiName}|${props.initialViewId}|${initialVersion}`;
  const [synced, setSynced] = useState(resolved);
  if (synced !== resolved) {
    setSynced(resolved);
    setViewId(props.initialViewId);
    setViewVersion(initialVersion);
    setStatus('idle');
    setBanner(null);
    setErrorMessage(null);
  }
  useLayoutEffect(() => {
    lastPayloadRef.current = null;
  }, [resolved]);

  // ---- Snapshot helpers ----------------------------------------------------

  const snapshotFromUrl = useCallback(
    (params: URLSearchParams): CreateViewPreferenceInput => {
      const filters = parseFilters(params);
      const columns = parseColumns(params);
      const sort = parseSort(params.get('sort'));
      const filterLogic = params.get('filterLogic');
      // Search (`?q=`) is intentionally NOT folded into `filters`. The
      // views schema has no search field, and a synthetic `{ field: 'q' }`
      // clause is rejected with 422 VIEW_FIELD_UNKNOWN. Operators must also
      // be the bare wire form (`like`, not `__like`) or Zod returns
      // VIEW_VALUE_INVALID. When filterLogic is set, filters are stored as
      // a tree; otherwise as AND of leaves.
      return {
        columns: ensureName(columns),
        filters: filtersToTree(toViewFilterTree(filters, filterLogic)) ?? {
          logic: 'and',
          clauses: [],
        },
        sort,
        density: 'comfortable',
      };
    },
    [],
  );

  // ---- Save state machine --------------------------------------------------

  const markSaved = useCallback((result: ViewPreferenceDTO) => {
    setViewId(result.id);
    setViewVersion(result.version);
    setStatus('saved');
    if (savedHoldRef.current) clearTimeout(savedHoldRef.current);
    savedHoldRef.current = setTimeout(() => setStatus('idle'), SAVED_HOLD_MS);
  }, []);

  const fireSave = useCallback(async () => {
    if (inFlightRef.current) {
      queuedRef.current = true;
      return;
    }
    inFlightRef.current = true;
    const payload = lastPayloadRef.current;
    if (!payload) {
      inFlightRef.current = false;
      return;
    }
    setStatus('saving');
    setErrorMessage(null);
    try {
      let result: ViewPreferenceDTO;
      if (payload.isCreate || !payload.view) {
        result = await postView(props.apiName, payload.body as CreateViewPreferenceInput);
      } else {
        result = await patchView(
          props.apiName,
          payload.view.id,
          payload.body as PatchViewPreferenceInput,
          viewVersion,
        );
      }
      markSaved(result);
    } catch (err) {
      const decoded = decodeError(err);
      if (decoded.statusCode === 412 && !payload.isCreate && payload.view) {
        // Someone else wrote the view: re-GET it and retry exactly once.
        const viewId = payload.view.id;
        try {
          const fresh = (await listViews(props.apiName)).find((v) => v.id === viewId);
          if (fresh) {
            setViewVersion(fresh.version);
            try {
              const retried = await patchView(
                props.apiName,
                viewId,
                payload.body as PatchViewPreferenceInput,
                fresh.version,
              );
              markSaved(retried);
              return;
            } catch (retryErr) {
              const second = decodeError(retryErr);
              setErrorMessage(
                second.statusCode === 412 ? VIEW_CONFLICT_MESSAGE : second.message,
              );
              setStatus('error');
              return;
            }
          }
        } catch (innerErr) {
          setErrorMessage(decodeError(innerErr).message);
          setStatus('error');
          return;
        }
        setErrorMessage(VIEW_CONFLICT_MESSAGE);
        setStatus('error');
        return;
      }
      if (decoded.statusCode === 409 && decoded.code === 'VIEW_LIMIT_REACHED') {
        setErrorMessage(VIEW_LIMIT_MESSAGE);
        setStatus('error');
        return;
      }
      if (decoded.statusCode === 403) {
        setBanner('forbidden');
        setViewId(null);
        setViewVersion(null);
      }
      setErrorMessage(decoded.message);
      setStatus('error');
    } finally {
      inFlightRef.current = false;
      if (queuedRef.current) {
        queuedRef.current = false;
        // Drain — re-snapshot from the latest URL and re-fire.
        scheduleFromUrl(sp);
      }
    }
  }, [props.apiName, sp, viewVersion, markSaved]);

  const scheduleFromUrl = useCallback(
    (params: URLSearchParams) => {
      const snapshot = snapshotFromUrl(params);
      const isCreate = viewId === null;
      lastPayloadRef.current = {
        view: isCreate
          ? null
          : ({ id: viewId!, version: viewVersion } as unknown as ViewPreferenceDTO),
        isCreate,
        body: isCreate
          ? snapshot
          : diffAgainstBaseline(snapshot, props.baselineView ?? null),
      };
      if (debounceRef.current) clearTimeout(debounceRef.current);
      debounceRef.current = setTimeout(() => {
        void fireSave();
      }, DEBOUNCE_MS);
    },
    [snapshotFromUrl, viewId, viewVersion, props.baselineView, fireSave],
  );

  // ---- React to URL changes -----------------------------------------------

  useEffect(() => {
    // Skip the very first render — we don't want to fire a save when the
    // page just mounted; only when the user actually does something.
    // The "first user action" semantics are: URL changes AFTER mount.
    if (debounceRef.current) clearTimeout(debounceRef.current);
    if (savedHoldRef.current) clearTimeout(savedHoldRef.current);

    // No-op when nothing is set on the URL (no columns, no filters, no
    // sort, no q, no pageSize change vs the default). We still allow a
    // save when there are columns OR a search/filter; bare default URLs
    // (e.g. ?limit=20) shouldn't trigger a write on first mount.
    if (!hasMeaningfulChange(sp)) return;

    scheduleFromUrl(sp);
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sp]);

  // ---- Cleanup on unmount --------------------------------------------------

  useEffect(() => {
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
      if (savedHoldRef.current) clearTimeout(savedHoldRef.current);
    };
  }, []);

  // ---- Manual retry --------------------------------------------------------

  const retry = useCallback(() => {
    setBanner(null);
    setErrorMessage(null);
    scheduleFromUrl(sp);
  }, [scheduleFromUrl, sp]);

  const isSaving = status === 'saving' || status === 'saved';

  return useMemo(
    () => ({
      status,
      banner,
      errorMessage,
      viewId,
      viewVersion,
      retry,
      isSaving,
    }),
    [status, banner, errorMessage, viewId, viewVersion, retry, isSaving],
  );
}

// ─── Pure helpers (exported for unit tests) ────────────────────────────────

/** Always include the canonical identifier (REQ-FE-COL-005). */
function ensureName(columns: string[]): string[] {
  const filtered = columns.filter((c) => c !== 'Name');
  return ['Name', ...filtered].slice(0, 50);
}

/**
 * Compute a meaningful-change signal: do any of the URL keys carry user
 * intent (columns, filters, q, sort, non-default pageSize)?
 */
export function hasMeaningfulChange(params: URLSearchParams): boolean {
  // A list opened from a record is a look at it, not how the person wants this list.
  if (params.get('from') === 'related' || params.has('productId')) return false;
  if (params.has('fields')) return true;
  if (params.has('sort')) return true;
  if (params.has('q')) return true;
  for (const key of params.keys()) {
    if (key.startsWith('filter[')) return true;
  }
  if (params.has('filterLogic')) return true;
  const limit = params.get('limit');
  const pageSize = params.get('pageSize');
  if (limit !== null && limit !== '20') return true;
  if (pageSize !== null && pageSize !== '20') return true;
  return false;
}

/**
 * Diff a current snapshot against the baseline view; emit only fields that
 * actually changed (per design #748 §8, PATCH body is partial).
 */
export function diffAgainstBaseline(
  current: CreateViewPreferenceInput,
  baseline: ViewPreferenceDTO | null,
): PatchViewPreferenceInput {
  const out: PatchViewPreferenceInput = {};
  if (!baseline) {
    // No baseline — send everything.
    return { ...current };
  }
  if (!sameArray(current.columns, baseline.columns)) out.columns = current.columns;
  if (!sameFilterTrees(current.filters, baseline.filters)) out.filters = current.filters;
  if (!sameSort(current.sort, baseline.sort)) out.sort = current.sort;
  if (current.density !== baseline.density) out.density = current.density;
  return out;
}

function sameArray(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function sameSort(a: SortKeyDTO[], b: SortKeyDTO[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i]!;
    const y = b[i]!;
    if (x.field !== y.field || x.direction !== y.direction) return false;
  }
  return true;
}

// ─── HTTP helpers (no React; pure browser fetch) ───────────────────────────

interface ViewError {
  statusCode: number;
  code: string;
  message: string;
}

function decodeError(err: unknown): ViewError {
  if (err instanceof BackendError) {
    return { statusCode: err.status, code: err.code ?? 'INTERNAL_ERROR', message: err.message };
  }
  const message = userMessage(err, NETWORK_COPY);
  return { statusCode: 0, code: err instanceof Error ? 'NETWORK_ERROR' : 'UNKNOWN', message };
}

async function failure(res: Response): Promise<BackendError> {
  return new BackendError(res.status, parseProblem(await res.text()));
}

async function listViews(apiName: string): Promise<ViewPreferenceDTO[]> {
  const res = await fetch(
    `/api/objects/${encodeURIComponent(apiName)}/views`,
    { method: 'GET', credentials: 'same-origin' },
  );
  if (res.status === 404) return [];
  if (!res.ok) {
    throw await failure(res);
  }
  const raw: unknown = await res.json();
  if (Array.isArray(raw)) return raw as ViewPreferenceDTO[];
  if (raw && typeof raw === 'object' && Array.isArray((raw as { items?: unknown }).items)) {
    return (raw as { items: ViewPreferenceDTO[] }).items;
  }
  throw new Error('malformed view list payload');
}

async function postView(
  apiName: string,
  body: CreateViewPreferenceInput,
): Promise<ViewPreferenceDTO> {
  const res = await fetch(
    `/api/objects/${encodeURIComponent(apiName)}/views`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify(body),
    },
  );
  if (!res.ok) {
    throw await failure(res);
  }
  return (await res.json()) as ViewPreferenceDTO;
}

async function patchView(
  apiName: string,
  id: string,
  body: PatchViewPreferenceInput,
  version: number | null,
): Promise<ViewPreferenceDTO> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  // Absent If-Match is accepted by the API (last write wins); with a cached
  // version we send the strong ETag so a concurrent write answers 412.
  if (version !== null) headers['If-Match'] = viewEtag(version);
  const res = await fetch(
    `/api/objects/${encodeURIComponent(apiName)}/views/${encodeURIComponent(id)}`,
    {
      method: 'PATCH',
      headers,
      credentials: 'same-origin',
      body: JSON.stringify(body),
    },
  );
  if (!res.ok) {
    throw await failure(res);
  }
  return (await res.json()) as ViewPreferenceDTO;
}
