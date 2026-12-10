import { describe, it, expect, beforeEach, vi } from 'vitest';
import { readPersisted, writePersisted, clearPersisted } from '../persistence';
import { TABS_SCHEMA_VERSION } from '../types';
import type { Tab, TabsPersistedShape, Tombstone } from '../types';

function makeTab(partial: Partial<Tab> = {}): Tab {
  return {
    id: 't1',
    kind: 'route-resolved',
    appName: 'sellium',
    tabSlug: 'leads',
    componentKey: 'BravikLeadsPage',
    label: 'Leads',
    pinned: false,
    openedAt: 1,
    lastAccessedAt: 1,
    membershipVersion: { counter: 1, actorId: 'test-actor' },
    ...partial,
  };
}

function makeShape(
  tabs: Tab[] = [],
  activeTabId: string | null = null,
  overrides: Partial<Omit<TabsPersistedShape, 'tabs' | 'activeTabId'>> = {},
): TabsPersistedShape {
  return {
    schemaVersion: TABS_SCHEMA_VERSION,
    tabs,
    activeTabId,
    tombstones: [],
    lastSeenByActor: {},
    localLamport: 1,
    ...overrides,
  };
}

function makeV1Shape(
  tabs: Tab[] = [],
  activeTabId: string | null = null,
): Record<string, unknown> {
  return { schemaVersion: 'v1', tabs, activeTabId };
}

interface MemoryStorage {
  store: Map<string, string>;
  failNext: boolean;
}

function memoryStorage(): MemoryStorage {
  return { store: new Map<string, string>(), failNext: false };
}

function installStub(storage: MemoryStorage): void {
  const stub: Storage = {
    length: 0,
    clear() {
      storage.store.clear();
    },
    getItem(key: string) {
      return storage.store.has(key) ? (storage.store.get(key) as string) : null;
    },
    key() {
      return null;
    },
    removeItem(key: string) {
      storage.store.delete(key);
    },
    setItem(key: string, value: string) {
      if (storage.failNext) {
        storage.failNext = false;
        const err = new Error('QuotaExceeded');
        err.name = 'QuotaExceededError';
        throw err;
      }
      storage.store.set(key, value);
    },
  } as unknown as Storage;
  vi.stubGlobal('localStorage', stub);
}

describe('persistence', () => {
  let storage: MemoryStorage;

  beforeEach(() => {
    storage = memoryStorage();
    installStub(storage);
  });

  describe('readPersisted', () => {
    it('drops the retired pinned-dashboard tab (the fake Inicio) and keeps the rest', () => {
      const stale = makeTab({ id: 'pinned-dashboard', appName: 'core', tabSlug: 'dashboard', pinned: true });
      const real = makeTab({ id: 'real', tabSlug: 'chat-console' });
      storage.store.set('vantegrate:tabs:v2', JSON.stringify(makeShape([stale, real], 'pinned-dashboard')));
      const r = readPersisted('vantegrate:tabs:v2');
      expect(r.evictionReason).toBeNull();
      expect(r.shape?.tabs.map((t) => t.id)).toEqual(['real']);
      // The stale tab was the active one: no active tab rather than a dangling id.
      expect(r.shape?.activeTabId).toBeNull();
    });

    it('keeps the active tab when only another tab was the retired one', () => {
      const stale = makeTab({ id: 'pinned-dashboard', pinned: true });
      const real = makeTab({ id: 'real' });
      storage.store.set('vantegrate:tabs:v2', JSON.stringify(makeShape([stale, real], 'real')));
      expect(readPersisted('vantegrate:tabs:v2').shape?.activeTabId).toBe('real');
    });

    it('returns "absent" when the storage key is unset', () => {
      const r = readPersisted('vantegrate:tabs:v1');
      expect(r.shape).toBeNull();
      expect(r.evictionReason).toBe('absent');
    });

    it('parses a valid v2 shape with tombstones + lastSeenByActor + localLamport', () => {
      const t = makeTab({ id: 'a' });
      const tombstones: Tombstone[] = [
        {
          routeKey: 'route-resolved:sellium:old:X',
          closedAt: 5000,
          closedVersion: { counter: 5, actorId: 'A' },
        },
      ];
      storage.store.set(
        'vantegrate:tabs:v1',
        JSON.stringify(
          makeShape([t], 'a', {
            tombstones,
            lastSeenByActor: { A: 5 },
            localLamport: 6,
          }),
        ),
      );
      const r = readPersisted('vantegrate:tabs:v1');
      expect(r.shape).toBeTruthy();
      expect(r.shape!.tabs).toEqual([t]);
      expect(r.shape!.activeTabId).toBe('a');
      expect(r.shape!.tombstones).toEqual(tombstones);
      expect(r.shape!.lastSeenByActor).toEqual({ A: 5 });
      expect(r.shape!.localLamport).toBe(6);
      expect(r.evictionReason).toBeNull();
    });

    it('discards a v1 shape (returns schema-mismatch)', () => {
      storage.store.set(
        'vantegrate:tabs:v1',
        JSON.stringify(makeV1Shape([makeTab({ id: 'a' })], 'a')),
      );
      const r = readPersisted('vantegrate:tabs:v1');
      expect(r.shape).toBeNull();
      expect(r.evictionReason).toBe('schema-mismatch');
    });

    it('heals a v2 shape missing tombstones, lastSeenByActor, and localLamport', () => {
      const t = makeTab({ id: 'a' });
      storage.store.set(
        'vantegrate:tabs:v1',
        JSON.stringify({
          schemaVersion: 'v2',
          tabs: [t],
          activeTabId: 'a',
        }),
      );
      const r = readPersisted('vantegrate:tabs:v1');
      expect(r.shape).toBeTruthy();
      expect(r.shape!.tabs).toEqual([t]);
      expect(r.shape!.activeTabId).toBe('a');
      expect(r.shape!.tombstones).toEqual([]);
      expect(r.shape!.lastSeenByActor).toEqual({});
      expect(r.shape!.localLamport).toBe(1);
      expect(r.evictionReason).toBeNull();
    });

    it('heals a v2 shape with partial fields (only lastSeenByActor present, no tombstones)', () => {
      const t = makeTab({ id: 'b' });
      storage.store.set(
        'vantegrate:tabs:v1',
        JSON.stringify({
          schemaVersion: 'v2',
          tabs: [t],
          activeTabId: 'b',
          lastSeenByActor: { X: 3 },
        }),
      );
      const r = readPersisted('vantegrate:tabs:v1');
      expect(r.shape).toBeTruthy();
      expect(r.shape!.tombstones).toEqual([]);
      expect(r.shape!.lastSeenByActor).toEqual({ X: 3 });
      expect(r.shape!.localLamport).toBe(1);
      expect(r.evictionReason).toBeNull();
    });

    it('returns a normalized v2 shape with all required fields populated (TDD normalized-shape contract)', () => {
      // Minimal valid v2 payload (no tombstones / lastSeenByActor / localLamport).
      storage.store.set(
        'vantegrate:tabs:v1',
        JSON.stringify({ schemaVersion: 'v2', tabs: [], activeTabId: null }),
      );
      const r = readPersisted('vantegrate:tabs:v1');
      expect(r.shape).toBeTruthy();
      // Required fields must be present and concrete (not undefined) on the
      // returned shape, satisfying the TabsPersistedShape type contract.
      const shape = r.shape!;
      expect(Array.isArray(shape.tombstones)).toBe(true);
      expect(shape.tombstones).toEqual([]);
      expect(typeof shape.lastSeenByActor).toBe('object');
      expect(shape.lastSeenByActor).toEqual({});
      expect(typeof shape.localLamport).toBe('number');
      expect(shape.localLamport).toBe(1);
      expect(shape.schemaVersion).toBe('v2');
      expect(shape.tabs).toEqual([]);
    });

    it('discards a shape with a future schema version (returns "schema-mismatch")', () => {
      storage.store.set(
        'vantegrate:tabs:v1',
        JSON.stringify({ schemaVersion: 'v99', tabs: [], activeTabId: null }),
      );
      const r = readPersisted('vantegrate:tabs:v1');
      expect(r.shape).toBeNull();
      expect(r.evictionReason).toBe('schema-mismatch');
    });

    it('discards malformed JSON (returns "parse-error")', () => {
      storage.store.set('vantegrate:tabs:v1', '{not valid json');
      const r = readPersisted('vantegrate:tabs:v1');
      expect(r.shape).toBeNull();
      expect(r.evictionReason).toBe('parse-error');
    });

    it('discards non-object JSON (returns "schema-mismatch")', () => {
      storage.store.set('vantegrate:tabs:v1', JSON.stringify(42));
      const r = readPersisted('vantegrate:tabs:v1');
      expect(r.shape).toBeNull();
      expect(r.evictionReason).toBe('schema-mismatch');
    });
  });

  describe('writePersisted', () => {
    it('writes the tagged v2 shape', () => {
      const r = writePersisted(
        'vantegrate:tabs:v1',
        makeShape([makeTab()], 't1'),
      );
      expect(r.ok).toBe(true);
      const stored = JSON.parse(storage.store.get('vantegrate:tabs:v1')!);
      expect(stored.schemaVersion).toBe('v2');
      expect(stored.tabs).toHaveLength(1);
    });

    it('evicts the oldest non-pinned tab on first quota error when exemptPinned=true', () => {
      const t1 = makeTab({ id: 't1' });
      const t2 = makeTab({ id: 't2' });
      const t3 = makeTab({ id: 't3', pinned: true });
      storage.failNext = true;
      const r = writePersisted(
        'vantegrate:tabs:v1',
        makeShape([t1, t2, t3], 't1'),
        { exemptPinned: true },
      );
      expect(r.ok).toBe(true);
      expect('evicted' in r && r.evicted ? r.evicted.id : null).toBe('t1');
      const stored = JSON.parse(storage.store.get('vantegrate:tabs:v1')!);
      expect(stored.tabs.map((t: Tab) => t.id)).toEqual(['t2', 't3']);
    });

    it('reports ok: false when quota exceeds both the first write and the eviction retry', () => {
      const t1 = makeTab({ id: 't1' });
      const originalSet = storage.store;
      const origSetItem = stubSetItem();
      try {
        installAlwaysFail();
        const r = writePersisted(
          'vantegrate:tabs:v1',
          makeShape([t1], 't1'),
          { exemptPinned: false },
        );
        expect(r.ok).toBe(false);
        if (!r.ok) {
          expect(r.shape.tabs).toHaveLength(1);
        }
      } finally {
        storage.store = originalSet;
        installStub(storage);
        origSetItem();
      }
    });

    it('refuses to evict when all tabs are pinned and quota fails', () => {
      const allPinned = [
        makeTab({ id: 'a', pinned: true }),
        makeTab({ id: 'b', pinned: true }),
      ];
      storage.failNext = true;
      const r = writePersisted(
        'vantegrate:tabs:v1',
        makeShape(allPinned, 'a'),
        { exemptPinned: true },
      );
      expect(r.ok).toBe(false);
    });
  });

  describe('clearPersisted', () => {
    it('removes the storage key', () => {
      storage.store.set('vantegrate:tabs:v1', '{}');
      clearPersisted('vantegrate:tabs:v1');
      expect(storage.store.has('vantegrate:tabs:v1')).toBe(false);
    });
  });
});

// Helpers — minimal stubs we don't expose.

function stubSetItem(): () => void {
  return () => undefined;
}

function installAlwaysFail(): void {
  const stub = {
    length: 0,
    clear() {
      // no-op
    },
    getItem(_key: string) {
      return null;
    },
    key() {
      return null;
    },
    removeItem(_key: string) {
      // no-op
    },
    setItem(_key: string, _value: string) {
      const err = new Error('QuotaExceeded');
      err.name = 'QuotaExceededError';
      throw err;
    },
  } as unknown as Storage;
  vi.stubGlobal('localStorage', stub);
}
