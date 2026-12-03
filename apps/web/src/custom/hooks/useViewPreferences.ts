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
//   • Otherwise, PATCH with `If-Match: <cached updatedAt>` header.
//   • Recover from 409 (VIEW_DEFAULT_ALREADY_EXISTS race) by GET → PATCH.
//   • Surface 403 (VIEW_PREFERENCE_FORBIDDEN) as a banner + retry.
//
// The hook returns the save status, the (live) viewId/updatedAt cache, and a
// retry function. ViewIndicator.tsx consumes the status.
//
// REQ-FE-VIEW-001..005.
// REQ-GEN-009: the hook is metadata-driven; no branching by objectKey.
// ---------------------------------------------------------------------------

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import {
  parseColumns,
  parseFilters,
  parseSort,
} from '@/core/lib/registry/useListViewState';
import { toViewFilterTree, sameFilterTrees } from '@/custom/lib/filterLogic';
import {
  type CreateViewPreferenceInput,
  type PatchViewPreferenceInput,
  type ViewPreferenceDTO,
  type ViewSaveStatus,
  type ViewBanner,
  type SortKeyDTO,
} from '@/custom/types/viewPreferences';

const DEBOUNCE_MS = 500;
const SAVED_HOLD_MS = 2000;

export interface UseViewPreferencesProps {
  /** Stored-form apiName (REQ-CONV-001). */
  apiName: string;
  /** Server-resolved view id; null when the user has no default view yet. */
  initialViewId: string | null;
  /** Server-resolved view updatedAt; used as the initial `If-Match` value. */
  initialViewUpdatedAt: string | null;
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
  /** Live updatedAt; updated after a successful POST/PATCH. */
  viewUpdatedAt: string | null;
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
  const [viewUpdatedAt, setViewUpdatedAt] = useState<string | null>(
    props.initialViewUpdatedAt,
  );
  const [status, setStatus] = useState<ViewSaveStatus>('idle');
  const [banner, setBanner] = useState<ViewBanner | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // Reset cached view when apiName changes (per-object view scope).
  // We intentionally mirror the parent's "view resolved" into our state.
  // The cascading-render warning is benign because the props only change on
  // navigation (the page-level reset effect).
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    setViewId(props.initialViewId);
    setViewUpdatedAt(props.initialViewUpdatedAt);
    setStatus('idle');
    setBanner(null);
    setErrorMessage(null);
    lastPayloadRef.current = null;
  }, [props.apiName, props.initialViewId, props.initialViewUpdatedAt]);
  /* eslint-enable react-hooks/set-state-in-effect */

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
        filters: toViewFilterTree(filters, filterLogic),
        sort,
        density: 'comfortable',
      };
    },
    [],
  );

  // ---- Save state machine --------------------------------------------------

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
      if (payload.isCreate) {
        result = await postView(props.apiName, payload.body as CreateViewPreferenceInput);
      } else if (payload.view && viewUpdatedAt) {
        result = await patchView(
          props.apiName,
          payload.view.id,
          payload.body as PatchViewPreferenceInput,
          viewUpdatedAt,
        );
      } else if (payload.view) {
        // No cached updatedAt — try without If-Match; the backend will either
        // accept (first save) or 409, which we recover from by GET → PATCH.
        result = await patchView(
          props.apiName,
          payload.view.id,
          payload.body as PatchViewPreferenceInput,
          '',
        );
      } else {
        // Fallback: treat as create.
        result = await postView(props.apiName, payload.body as CreateViewPreferenceInput);
      }
      setViewId(result.id);
      setViewUpdatedAt(result.updatedAt);
      setStatus('saved');
      if (savedHoldRef.current) clearTimeout(savedHoldRef.current);
      savedHoldRef.current = setTimeout(() => setStatus('idle'), SAVED_HOLD_MS);
    } catch (err) {
      const decoded = decodeError(err);
      if (decoded.statusCode === 409 && !payload.isCreate) {
        // Concurrent POST won the race — GET, then PATCH the resolved id.
        try {
          const list = await listViews(props.apiName);
          const winning = list.find((v) => v.isDefault) ?? list[0] ?? null;
          if (winning) {
            setViewId(winning.id);
            setViewUpdatedAt(winning.updatedAt);
            const retried = await patchView(
              props.apiName,
              winning.id,
              payload.body as PatchViewPreferenceInput,
              winning.updatedAt,
            );
            setViewUpdatedAt(retried.updatedAt);
            setStatus('saved');
            if (savedHoldRef.current) clearTimeout(savedHoldRef.current);
            savedHoldRef.current = setTimeout(() => setStatus('idle'), SAVED_HOLD_MS);
            return;
          }
        } catch (innerErr) {
          // fallthrough to error
          setErrorMessage(decodeError(innerErr).message);
        }
      }
      if (decoded.statusCode === 403) {
        setBanner('forbidden');
        setViewId(null);
        setViewUpdatedAt(null);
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
  }, [props.apiName, sp, viewUpdatedAt]);

  const scheduleFromUrl = useCallback(
    (params: URLSearchParams) => {
      const snapshot = snapshotFromUrl(params);
      const isCreate = viewId === null;
      lastPayloadRef.current = {
        view: isCreate
          ? null
          : ({ id: viewId!, updatedAt: viewUpdatedAt } as unknown as ViewPreferenceDTO),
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
    [snapshotFromUrl, viewId, viewUpdatedAt, props.baselineView, fireSave],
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
      viewUpdatedAt,
      retry,
      isSaving,
    }),
    [status, banner, errorMessage, viewId, viewUpdatedAt, retry, isSaving],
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

interface BackendError {
  statusCode: number;
  code: string;
  message: string;
}

function decodeError(err: unknown): BackendError {
  if (err instanceof Error) {
    const m = err.message.match(/returned (\d+): (.+)/);
    if (m) {
      try {
        const body = JSON.parse(m[2]);
        return {
          statusCode: parseInt(m[1], 10),
          code: body.code ?? 'INTERNAL_ERROR',
          message: body.message ?? m[2],
        };
      } catch {
        // fallthrough
      }
    }
    return { statusCode: 0, code: 'NETWORK_ERROR', message: err.message };
  }
  return { statusCode: 0, code: 'UNKNOWN', message: String(err) };
}

async function listViews(apiName: string): Promise<ViewPreferenceDTO[]> {
  const res = await fetch(
    `/api/objects/${encodeURIComponent(apiName)}/views`,
    { method: 'GET', credentials: 'same-origin' },
  );
  if (res.status === 404) return [];
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`backend returned ${res.status}: ${text}`);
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
    throw new Error(`backend returned ${res.status}: ${await res.text()}`);
  }
  return (await res.json()) as ViewPreferenceDTO;
}

async function patchView(
  apiName: string,
  id: string,
  body: PatchViewPreferenceInput,
  ifMatch: string,
): Promise<ViewPreferenceDTO> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (ifMatch) headers['If-Match'] = ifMatch;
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
    throw new Error(`backend returned ${res.status}: ${await res.text()}`);
  }
  return (await res.json()) as ViewPreferenceDTO;
}
