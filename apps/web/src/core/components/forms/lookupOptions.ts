/**
 * Client-side lookup option loader for generic form modals.
 *
 * List/detail screens hydrate options on the server. Related-list create
 * (and any other EntityFormModal that forgot to pass them) still needs a
 * catalogue — LookupField fetches here when the seeded list is empty.
 * In-flight requests are shared per target so N product lines share one GET.
 */

import { BackendError } from '@/core/lib/errors/userError';
import { LOOKUP_NAMELESS } from '@/core/lib/registry/lookupNames';

/** `unresolved`: the record of this id has no name to show; `label` says why. Not a choice. */
export type LookupOption = { value: string; label: string; unresolved?: boolean };

const LABEL_KEYS = [
  'name',
  'label',
  'title',
  'displayName',
  'nombre',
  'titulo',
  'sku',
];

const cache = new Map<string, LookupOption[]>();
const inflight = new Map<string, Promise<LookupOption[]>>();

export function deriveLookupLabel(
  data: Record<string, unknown> | null | undefined,
  fallbackId: string,
): string {
  const payload = data ?? {};
  const lookup = new Map<string, string>();
  for (const key of Object.keys(payload)) {
    lookup.set(key.toLowerCase(), key);
  }
  for (const labelKey of LABEL_KEYS) {
    const actualKey = lookup.get(labelKey);
    if (!actualKey) continue;
    const value = payload[actualKey];
    if (typeof value === 'string' && value.trim().length > 0) {
      return value.trim();
    }
  }
  return fallbackId;
}

export function resetLookupOptionsCache(): void {
  cache.clear();
  inflight.clear();
}

export async function fetchLookupOptions(
  targetApiName: string,
): Promise<LookupOption[]> {
  const cached = cache.get(targetApiName);
  if (cached) return cached;

  const pending = inflight.get(targetApiName);
  if (pending) return pending;

  const promise = (async () => {
    const qs = new URLSearchParams({
      legacy: 'offset',
      page: '1',
      pageSize: '100',
      sort: '-createdAt',
    });
    const res = await fetch(
      `/api/objects/${encodeURIComponent(targetApiName)}/records?${qs}`,
      { cache: 'no-store' },
    );
    if (!res.ok) throw new BackendError(res.status);
    const body = (await res.json()) as {
      items?: Array<{ id: string; data?: Record<string, unknown> }>;
    };
    const items = Array.isArray(body.items) ? body.items : [];
    const options = items.map((item) => ({
      value: item.id,
      label: deriveLookupLabel(item.data, LOOKUP_NAMELESS),
    }));
    cache.set(targetApiName, options);
    return options;
  })().finally(() => {
    inflight.delete(targetApiName);
  });

  inflight.set(targetApiName, promise);
  return promise;
}
