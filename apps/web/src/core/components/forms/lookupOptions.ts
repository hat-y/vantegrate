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
import { recordDisplayLabel } from '@/core/lib/registry/recordDisplayLabel';
import type { RecordEnvelope } from '@/core/types/customObjects';

/** `unresolved`: the record of this id has no name to show; `label` says why. Not a choice. */
export type LookupOption = {
  value: string;
  label: string;
  unresolved?: boolean;
  stock?: number;
  sku?: string;
  /** A product: what it costs and in which currency. */
  priceCents?: number;
  currency?: string;
};

/** What an option carries of a record besides its name. */
export function optionFacts(data: Record<string, unknown> | null | undefined): Omit<LookupOption, 'value' | 'label'> {
  const { stock, priceCents, currency, sku } = data ?? {};
  return {
    ...(typeof stock === 'number' && Number.isFinite(stock) ? { stock } : {}),
    ...(typeof sku === 'string' && sku.trim() ? { sku: sku.trim() } : {}),
    ...(typeof priceCents === 'number' && Number.isInteger(priceCents) ? { priceCents } : {}),
    ...(typeof currency === 'string' && /^[A-Z]{3}$/.test(currency) ? { currency } : {}),
  };
}

/** A catalogue this long may be cut: the rest is only reachable by asking the server. */
export const LOOKUP_PAGE_SIZE = 100;
const SEARCH_PAGE_SIZE = 20;
/** Longest `q` the records API accepts. */
export const LOOKUP_SEARCH_MAX = 200;

type ListBody = {
  items?: Array<{ id: string; data?: Record<string, unknown> }>;
  nextCursor?: string | null;
};

async function readRecords(targetApiName: string, qs: URLSearchParams, signal?: AbortSignal) {
  const res = await fetch(
    `/api/objects/${encodeURIComponent(targetApiName)}/records?${qs}`,
    { cache: 'no-store', signal },
  );
  if (!res.ok) throw new BackendError(res.status);
  const body = (await res.json()) as ListBody;
  const options: LookupOption[] = (Array.isArray(body.items) ? body.items : []).map((item) => ({
    value: item.id,
    label: deriveLookupLabel(item.data, LOOKUP_NAMELESS),
    ...optionFacts(item.data),
  }));
  return { options, more: Boolean(body.nextCursor) };
}

/** The records that match `q` (the API's `q` needs the cursor envelope, so no `legacy`). */
export function searchLookupOptions(
  targetApiName: string,
  q: string,
  signal?: AbortSignal,
): Promise<{ options: LookupOption[]; more: boolean }> {
  const qs = new URLSearchParams({ q, limit: String(SEARCH_PAGE_SIZE) });
  return readRecords(targetApiName, qs, signal);
}

const cache = new Map<string, LookupOption[]>();
const inflight = new Map<string, Promise<LookupOption[]>>();

export function deriveLookupLabel(
  data: Record<string, unknown> | null | undefined,
  fallbackId: string,
): string {
  // The record's own title first; a SKU still tells apart a product without one.
  const title = recordDisplayLabel({ id: fallbackId, data: data ?? {} } as RecordEnvelope);
  if (title !== fallbackId) return title;
  const sku = Object.entries(data ?? {}).find(([key]) => key.toLowerCase() === 'sku')?.[1];
  return typeof sku === 'string' && sku.trim() ? sku.trim() : fallbackId;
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
      pageSize: String(LOOKUP_PAGE_SIZE),
      sort: '-createdAt',
    });
    const { options } = await readRecords(targetApiName, qs);
    cache.set(targetApiName, options);
    return options;
  })().finally(() => {
    inflight.delete(targetApiName);
  });

  inflight.set(targetApiName, promise);
  return promise;
}
