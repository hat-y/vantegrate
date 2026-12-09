// ---------------------------------------------------------------------------
// viewPreferencesClient.ts — typed server-side wrappers for the
// view_preferences endpoints (PR3b WU-9).
//
// Funnels through `customObjectsFetch` (customObjectsClient.ts) so cookie
// auth + error envelope decoding are inherited. The client's shape matches
// the backend PR2a apply #737 surface:
//   - GET    /api/v1/objects/:apiName/views      → { items: ViewDto[] }
//   - POST   /api/v1/objects/:apiName/views      → ViewDto (409 VIEW_LIMIT_REACHED)
//   - PATCH  /api/v1/objects/:apiName/views/:id  → ViewDto (If-Match: "<version>",
//                                                  412 PRECONDITION_FAILED)
// There is no PUT. Paths are relative to backServerFetch, which adds /api/v1.
//
// REQ-FE-VIEW-001 (GET on mount).
// REQ-FE-VIEW-002 (PATCH with If-Match).
// REQ-FE-VIEW-003 (POST auto-create on first user action).
//
// Server-only. Do NOT import from a 'use client' file.
// ---------------------------------------------------------------------------

import { cache } from 'react';
import { backServerFetch } from '@/core/lib/backServerFetch';
import { CustomObjectError } from '@/custom/types/customObjects';
import { viewEtag } from '@/custom/types/viewPreferences';
import type {
  CreateViewPreferenceInput,
  PatchViewPreferenceInput,
  ViewPreferenceDTO,
} from '@/custom/types/viewPreferences';

/**
 * Wrap a backServerFetch error into a CustomObjectError when possible.
 * Mirrors `tryDecodeBackendError` in customObjectsClient.ts; this client
 * intentionally duplicates the helper so it can stand alone (the shared
 * helper is not exported today).
 */
function decodeError(err: unknown): never {
  if (err instanceof CustomObjectError) throw err;
  if (err instanceof Error) {
    const match = err.message.match(/backend returned (\d+): (.+)/);
    if (match) {
      try {
        const body = JSON.parse(match[2]);
        throw new CustomObjectError(
          parseInt(match[1], 10),
          body.code ?? 'INTERNAL_ERROR',
          body.message ?? match[2],
          body.issues,
        );
      } catch (e) {
        if (e instanceof CustomObjectError) throw e;
        // fallthrough
      }
    }
  }
  throw err;
}

async function getJson<T>(path: string): Promise<T> {
  try {
    return await backServerFetch<T>(path);
  } catch (err) {
    decodeError(err);
  }
}

async function sendJson<T>(path: string, init: RequestInit): Promise<T> {
  try {
    return await backServerFetch<T>(path, init);
  } catch (err) {
    decodeError(err);
  }
}

/**
 * GET /api/v1/objects/:apiName/views → list of view preferences for the
 * signed-in user. Returns [] on 404 (no view_preferences row yet) so the
 * hook can rely on a stable shape.
 */
export async function listViewPreferences(
  apiName: string,
): Promise<ViewPreferenceDTO[]> {
  try {
    const raw = await getJson<unknown>(
      `/objects/${encodeURIComponent(apiName)}/views`,
    );
    return unwrapList(raw, apiName);
  } catch (err) {
    if (err instanceof CustomObjectError && err.statusCode === 404) return [];
    throw err;
  }
}

/**
 * POST /api/v1/objects/:apiName/views — first-time auto-create.
 * Returns the created row (server-assigned id + version).
 */
export async function createViewPreference(
  apiName: string,
  payload: CreateViewPreferenceInput,
): Promise<ViewPreferenceDTO> {
  return sendJson<ViewPreferenceDTO>(
    `/objects/${encodeURIComponent(apiName)}/views`,
    {
      method: 'POST',
      body: JSON.stringify(payload),
      headers: { 'Content-Type': 'application/json' },
    },
  );
}

/**
 * PATCH /api/v1/objects/:apiName/views/:id — partial update.
 * `version` is the cached view `version`, sent as the strong ETag
 * `If-Match: "<version>"`; the backend answers 412 PRECONDITION_FAILED when
 * the row has moved on (useViewPreferences re-GETs and retries once).
 */
export async function patchViewPreference(
  apiName: string,
  id: string,
  payload: PatchViewPreferenceInput,
  version: number,
): Promise<ViewPreferenceDTO> {
  return sendJson<ViewPreferenceDTO>(
    `/objects/${encodeURIComponent(apiName)}/views/${encodeURIComponent(id)}`,
    {
      method: 'PATCH',
      body: JSON.stringify(payload),
      headers: {
        'Content-Type': 'application/json',
        'If-Match': viewEtag(version),
      },
    },
  );
}

/**
 * DELETE /api/v1/objects/:apiName/views/:id — remove a saved view.
 * Exposed for completeness; PR3b's hook does not call it today, but the
 * surface is symmetrical with the backend (PR2a spec #729 REQ-VIEW-ENDPOINT-*).
 */
export async function deleteViewPreference(
  apiName: string,
  id: string,
): Promise<void> {
  try {
    await backServerFetch<unknown>(
      `/objects/${encodeURIComponent(apiName)}/views/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
    );
  } catch (err) {
    decodeError(err);
  }
}

/**
 * Unwrap a payload that may be either `{ items: [...] }` (PR2a envelope)
 * or a bare array (defensive — older backends may return either).
 */
function unwrapList(raw: unknown, apiName: string): ViewPreferenceDTO[] {
  if (Array.isArray(raw)) return raw as ViewPreferenceDTO[];
  if (raw && typeof raw === 'object' && Array.isArray((raw as { items?: unknown }).items)) {
    return (raw as { items: ViewPreferenceDTO[] }).items;
  }
  throw new CustomObjectError(
    502,
    'SCHEMA_VALIDATION',
    `listViewPreferences(${apiName}): expected an array or {items: array}`,
  );
}

/**
 * Memoize the list call per request via React.cache so a render that hits
 * both the server fetch and a re-render (e.g. RSC streaming) does not pay
 * for two network roundtrips. Matches the listFields memoization pattern
 * in customObjectsClient.ts.
 */
export const listViewPreferencesCached = cache(listViewPreferences);
