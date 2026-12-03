// ---------------------------------------------------------------------------
// objectLabels.ts — resolve ObjectDefinition label/pluralLabel for chrome.
// ---------------------------------------------------------------------------

import { cache } from 'react';
import { backServerFetch } from '@/core/lib/backServerFetch';
import type { ObjectDefinition } from '@/custom/types/customObjects';
import type { ObjectLabelInfo } from './entityLabels';

function unwrapItems(raw: unknown): unknown[] {
  if (Array.isArray(raw)) return raw;
  if (typeof raw === 'object' && raw !== null) {
    const obj = raw as { items?: unknown[] };
    if (Array.isArray(obj.items)) return obj.items;
  }
  return [];
}

const listObjectsCached = cache(async (): Promise<ObjectDefinition[]> => {
  try {
    const raw = await backServerFetch<unknown>('/objects');
    return unwrapItems(raw) as ObjectDefinition[];
  } catch {
    return [];
  }
});

/**
 * Resolve display labels for an object apiName from the registry catalog.
 * Prefer this over bare `pluralLabelEs(apiName)` so English apiNames like
 * `Order` render as schema plurals (`Pedidos`) instead of `Orderes`.
 */
export async function resolveObjectLabelInfo(
  apiName: string,
): Promise<ObjectLabelInfo> {
  const objects = await listObjectsCached();
  const match = objects.find(
    (o) => o.apiName.toLowerCase() === apiName.trim().toLowerCase(),
  );
  if (!match) return {};
  return {
    label: match.label,
    pluralLabel: match.pluralLabel,
  };
}
