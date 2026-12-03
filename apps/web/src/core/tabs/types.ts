// NavApp / NavTab live in src/core/navigation/types.ts (canonical).
// Re-exported here so existing `import { NavApp } from '@/core/tabs/types'`
// keeps working.
export type { NavApp, NavTab, NavProfile } from '../navigation/types';
import type { NavApp, NavProfile } from '../navigation/types';

/* Lamport causal versioning                                                   */

export type LamportVersion = { counter: number; actorId: string };

/** Lexicographic comparison: counter first, then actorId as tie-breaker. */
export function compareLamport(a: LamportVersion, b: LamportVersion): number {
  if (a.counter !== b.counter) return a.counter - b.counter;
  return a.actorId < b.actorId ? -1 : a.actorId > b.actorId ? 1 : 0;
}

/** Returns the lexicographically greater Lamport version. */
export function maxLamport(a: LamportVersion, b: LamportVersion): LamportVersion {
  return compareLamport(a, b) >= 0 ? a : b;
}

/* Open-tabs schema                                                            */

export type TabId = string;

export type Tab = {
  id: TabId;
  kind: 'route-fixed' | 'route-resolved';
  appName: string;
  tabSlug: string;
  componentKey: string;
  /** Spanish UI label per project convention. */
  label: string;
  pinned: boolean;
  /** Epoch ms when the tab was most recently pinned (undefined if never pinned).
   *  Drives the sort order of the pinned block. */
  pinnedAt?: number;
  /** Epoch ms when the tab was first added to the open set. */
  openedAt: number;
  /** Epoch ms most-recent click/activate. */
  lastAccessedAt: number;
  /** Where the tab was opened from. Used by the workspace tab bar to
   *  paint a temporary "newly opened" highlight for ~3s when the tab
   *  came from the App Launcher. Optional for backward-compat with
   *  already-persisted tabs (treated as 'navigation' when missing). */
  openedFrom?: 'launcher' | 'navigation' | 'auto';
  /** Lamport version of the most recent membership-touching operation
   *  (OPEN, OPEN-reuse, TOUCH, ACTIVATE, PIN, UNPIN, MOVE). Compared via
   *  compareLamport() against Tombstone.closedVersion in the merge. */
  membershipVersion: LamportVersion;
};

export type Tombstone = {
  routeKey: string;
  closedAt: number;                   // wall-clock ms; for compaction only
  closedVersion: LamportVersion;      // causal: dominates any open whose membershipVersion < closedVersion
};

export type TabsState = {
  tabs: Tab[];
  activeTabId: TabId | null;
  capModalPending: Tab | null;
  /** State-owned tombstone list. */
  tombstones: Tombstone[];
  /** Per-actor highest seen counter. */
  lastSeenByActor: Record<string, number>;
  /** This window's current Lamport counter. */
  localLamport: number;
};

export const INITIAL_TABS_STATE: TabsState = {
  tabs: [],
  activeTabId: null,
  capModalPending: null,
  tombstones: [],
  lastSeenByActor: {},
  localLamport: 1,
};

/* Reducer action union                                                        */

export type TabsAction =
  | { type: 'OPEN'; tab: Tab }
  | { type: 'CLOSE'; id: TabId; tombstone?: Tombstone }
  | { type: 'PIN'; id: TabId }
  | { type: 'UNPIN'; id: TabId }
  | { type: 'ACTIVATE'; id: TabId }
  | { type: 'TOUCH'; id: TabId; at: number }
  | { type: 'MOVE'; id: TabId; toIndex: number }
  | { type: 'REPLACE_ALL'; state: Omit<TabsState, 'capModalPending'> }
  | { type: 'CLEAR' }
  | { type: 'SEED'; tabs: Tab[] }
  | { type: 'REOPEN_LAST_CLOSED' }
  | { type: 'CAP_REJECTED'; pendingTab: Tab }
  | { type: 'CAP_RESOLVED' };

/* Persistence / BroadcastChannel envelope                                     */

export type TabsPersistedShape = {
  schemaVersion: 'v2';
  tabs: Tab[];
  activeTabId: TabId | null;
  /** State-owned tombstone list. */
  tombstones: Tombstone[];
  /** Per-actor highest seen counter. */
  lastSeenByActor: Record<string, number>;
  /** Highest counter the publisher has issued locally. */
  localLamport: number;
};

/** Current supported schema version. */
export const TABS_SCHEMA_VERSION = 'v2' as const;

/* TabsConfig — the SDK contract between mechanism and policy                */

export type TabsConfig = {
  /** Tabs created on first load (or after `clear()`). */
  pinnedSeed: Tab[];

  /** Hard cap on non-pinned tabs. */
  cap: { max: number; exemptPinned: boolean };

  /** Maximum items in the App Launcher's "Tabs recientes". */
  recentLimit: number;

  
  overflowTriggerTabs: number;

  /** localStorage key (use the versioned suffix by convention). */
  storageKey: string;

  /** BroadcastChannel name. */
  broadcastChannel: string;

  /** Returns the catalog filtered by profile. */
  catalog(profile: NavProfile): { apps: NavApp[] };

  /** Tabs whose URL is a legacy fixed route (bypasses the resolver). */
  routeFixed: Tab[];
};

/* Coalesce helper for broadcast                                                */

/** A nanosecond-ish identifier used for sender-id checks. */
export type SenderId = string;
