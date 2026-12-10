import {
  TABS_SCHEMA_VERSION,
  type Tab,
  type TabsPersistedShape,
  type Tombstone,
} from './types';

export type EvictionReason = 'schema-mismatch' | 'parse-error' | 'absent' | null;

export interface ReadResult {
  shape: TabsPersistedShape | null;
  evictionReason: EvictionReason;
}

function getLocalStorage(): Storage | undefined {
  if (typeof localStorage === 'undefined') return undefined;
  return localStorage;
}

// Dedupes tabs whose `id` is repeated. Tab ids are unique by
// construction (randomUUID); the dedupe here guards only against a
// buggy serialization round-trip that produced collisions.
function dedupeByRoute(tabs: Tab[]): Tab[] {
  const seen = new Set<string>();
  const out: Tab[] = [];
  for (const t of tabs) {
    if (seen.has(t.id)) continue;
    seen.add(t.id);
    out.push(t);
  }
  return out;
}

/**
 * Ids of tabs that no longer exist in the product. The fake "Inicio"/Dashboard pinned tab was
 * removed (there is no general home): a store written by an older build is cleaned on read.
 */
const RETIRED_TAB_IDS: ReadonlySet<string> = new Set(['pinned-dashboard']);

export function readPersisted(storageKey: string): ReadResult {
  const storage = getLocalStorage();
  if (!storage) return { shape: null, evictionReason: 'absent' };
  let raw: string | null;
  try {
    raw = storage.getItem(storageKey);
  } catch {
    return { shape: null, evictionReason: 'absent' };
  }
  if (!raw) return { shape: null, evictionReason: 'absent' };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { shape: null, evictionReason: 'parse-error' };
  }
  if (!parsed || typeof parsed !== 'object') {
    return { shape: null, evictionReason: 'schema-mismatch' };
  }
  const obj = parsed as Record<string, unknown>;
  if (obj.schemaVersion !== TABS_SCHEMA_VERSION) {
    return { shape: null, evictionReason: 'schema-mismatch' };
  }
  // Heal missing v2 causal fields so a persisted shape from an older
  // v2 build (or a manually written shape) is safe to load.
  const tombstones: Tombstone[] = Array.isArray(obj.tombstones)
    ? (obj.tombstones as Tombstone[])
    : [];
  const lastSeenByActor: Record<string, number> =
    obj.lastSeenByActor && typeof obj.lastSeenByActor === 'object'
      ? (obj.lastSeenByActor as Record<string, number>)
      : {};
  const localLamport: number =
    typeof obj.localLamport === 'number' ? obj.localLamport : 1;
  const liveTabs = (Array.isArray(obj.tabs) ? (obj.tabs as Tab[]) : []).filter(
    (t) => !RETIRED_TAB_IDS.has(t?.id),
  );
  const rawActive = (obj.activeTabId as string) ?? null;
  const healed: TabsPersistedShape = {
    schemaVersion: TABS_SCHEMA_VERSION,
    tabs: dedupeByRoute(liveTabs),
    activeTabId: rawActive !== null && RETIRED_TAB_IDS.has(rawActive) ? null : rawActive,
    tombstones,
    lastSeenByActor,
    localLamport,
  };
  return { shape: healed, evictionReason: null };
}

export interface WriteOpts {
  exemptPinned?: boolean;
}

export type WriteResult =
  | { ok: true; evicted: Tab | null }
  | { ok: false; shape: TabsPersistedShape };

export function writePersisted(
  storageKey: string,
  shape: TabsPersistedShape,
  opts: WriteOpts = {},
): WriteResult {
  const storage = getLocalStorage();
  if (!storage) return { ok: true, evicted: null };
  const deduped: TabsPersistedShape = {
    ...shape,
    schemaVersion: TABS_SCHEMA_VERSION,
    tabs: dedupeByRoute(shape.tabs),
  };
  try {
    storage.setItem(storageKey, JSON.stringify(deduped));
    return { ok: true, evicted: null };
  } catch {
    // Quota error path. The browser typically throws
    // `QuotaExceededError` (or `NS_ERROR_DOM_QUOTA_REACHED` in Firefox).
    // We don't discriminate; any throw from setItem takes the eviction path.
    if (deduped.tabs.length === 0) return { ok: false, shape: deduped };

    if (!opts.exemptPinned) {
      // Without exemption, evict the last tab in array order (insertion
      // order is roughly FIFO).
      const last = deduped.tabs[deduped.tabs.length - 1];
      const reduced: TabsPersistedShape = {
        ...deduped,
        tabs: deduped.tabs.slice(0, -1),
        activeTabId: deduped.activeTabId === last.id ? null : deduped.activeTabId,
      };
      try {
        storage.setItem(storageKey, JSON.stringify(reduced));
        return { ok: true, evicted: last };
      } catch {
        return { ok: false, shape: deduped };
      }
    }

    // exemptPinned: drop the first non-pinned tab.
    const idx = deduped.tabs.findIndex((t) => !t.pinned);
    if (idx === -1) {
      // All tabs are pinned — nothing to evict.
      return { ok: false, shape: deduped };
    }
    const evicted = deduped.tabs[idx];
    const reduced: TabsPersistedShape = {
      ...deduped,
      tabs: [...deduped.tabs.slice(0, idx), ...deduped.tabs.slice(idx + 1)],
      activeTabId: deduped.activeTabId === evicted.id ? null : deduped.activeTabId,
    };
    try {
      storage.setItem(storageKey, JSON.stringify(reduced));
      return { ok: true, evicted };
    } catch {
      return { ok: false, shape: deduped };
    }
  }
}

export function clearPersisted(storageKey: string): void {
  const storage = getLocalStorage();
  if (!storage) return;
  try {
    storage.removeItem(storageKey);
  } catch {
    // ignore — defensive
  }
}
