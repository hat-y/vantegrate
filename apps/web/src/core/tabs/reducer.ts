import {
  type Tab,
  type TabId,
  type TabsState,
  type TabsAction,
  type Tombstone,
  type LamportVersion,
  INITIAL_TABS_STATE,
  compareLamport,
  maxLamport,
} from './types';
import { SENDER_ID } from './broadcast';

// ---------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------

/** Maximum tombstones kept in state. Oldest evicted by closedAt. */
const MAX_TOMBSTONES = 50;

/**
 * Deterministic route key from a tab's identity tuple.
 * Must stay consistent with `sameRoute`.
 */
export function routeKey(
  t: Pick<Tab, 'kind' | 'appName' | 'tabSlug' | 'componentKey'>,
): string {
  return `${t.kind}|${t.appName}|${t.tabSlug}|${t.componentKey}`;
}

function sameRoute(a: Tab, b: Tab): boolean {
  return (
    a.kind === b.kind &&
    a.appName === b.appName &&
    a.tabSlug === b.tabSlug &&
    a.componentKey === b.componentKey
  );
}

function pickNeighbor(tabs: Tab[], closedId: TabId): TabId | null {
  const idx = tabs.findIndex((t) => t.id === closedId);
  if (idx === -1) return null;
  const right = tabs[idx + 1];
  if (right) return right.id;
  const left = tabs[idx - 1];
  if (left) return left.id;
  return null;
}

/** Tick the local Lamport counter and return the new counter value. */
function tickLamport(state: TabsState): number {
  return state.localLamport + 1;
}

/** Build a fresh LamportVersion from the next counter. */
function freshVersion(state: TabsState): {
  nextLamport: number;
  version: LamportVersion;
} {
  const nextLamport = tickLamport(state);
  return { nextLamport, version: { counter: nextLamport, actorId: SENDER_ID } };
}

/**
 * Merge two per-actor lastSeenByActor maps, keeping max per actor.
 */
export function mergeLastSeenByActor(
  a: Record<string, number>,
  b: Record<string, number>,
): Record<string, number> {
  const out = { ...a };
  for (const [k, v] of Object.entries(b)) {
    if ((out[k] ?? 0) < v) out[k] = v;
  }
  return out;
}

/**
 * Merge two tombstone arrays: union by routeKey, keep strict-max by
 * closedVersion (lexicographic Lamport), then bound to MAX_TOMBSTONES
 * oldest-first by closedAt.
 */
export function unionTombstones(
  local: Tombstone[],
  remote: Tombstone[],
): Tombstone[] {
  const byRoute = new Map<string, Tombstone>();
  for (const tb of local) {
    const existing = byRoute.get(tb.routeKey);
    if (!existing || compareLamport(tb.closedVersion, existing.closedVersion) > 0) {
      byRoute.set(tb.routeKey, tb);
    }
  }
  for (const tb of remote) {
    const existing = byRoute.get(tb.routeKey);
    if (!existing || compareLamport(tb.closedVersion, existing.closedVersion) > 0) {
      byRoute.set(tb.routeKey, tb);
    }
  }
  return [...byRoute.values()]
    .sort((a, b) => a.closedAt - b.closedAt)
    .slice(-MAX_TOMBSTONES);
}

/**
 * Resolve activeTabId after a REPLACE_ALL merge.
 *
 * Captures localActiveIdx BEFORE the merge so neighbor selection uses
 * pre-merge state.tabs order (design §2.4).
 */
export function resolveActiveAfterMerge(
  localActiveId: TabId | null,
  localActiveIdx: number,
  preMergeTabs: Tab[],
  merged: Tab[],
): TabId | null {
  if (!localActiveId) return merged[0]?.id ?? null;
  const mergedIds = new Set(merged.map((t) => t.id));

  // Local active survived — keep it.
  if (mergedIds.has(localActiveId)) return localActiveId;

  // Right-then-left neighbor in LOCAL pre-merge order.
  for (let i = localActiveIdx + 1; i < preMergeTabs.length; i++) {
    if (mergedIds.has(preMergeTabs[i].id)) return preMergeTabs[i].id;
  }
  for (let i = localActiveIdx - 1; i >= 0; i--) {
    if (mergedIds.has(preMergeTabs[i].id)) return preMergeTabs[i].id;
  }

  // No neighbors survived — pick the merged head or null.
  return merged[0]?.id ?? null;
}

// ---------------------------------------------------------------
// Reducer
// ---------------------------------------------------------------

export function reducer(state: TabsState, action: TabsAction): TabsState {
  switch (action.type) {
    // -------------------------------------------------------
    // OPEN
    // -------------------------------------------------------
    case 'OPEN': {
      const incoming = action.tab;
      const existing = state.tabs.find((t) => sameRoute(t, incoming));

      if (existing) {
        // Reuse: bump membershipVersion + update lastAccessedAt.
        const { nextLamport, version } = freshVersion(state);
        return {
          ...state,
          localLamport: nextLamport,
          activeTabId: existing.id,
          tabs: state.tabs.map((t) =>
            t.id === existing.id
              ? { ...t, lastAccessedAt: incoming.lastAccessedAt, membershipVersion: version }
              : t,
          ),
        };
      }

      // New tab: append, set membershipVersion from fresh Lamport tick.
      const { nextLamport, version } = freshVersion(state);
      return {
        ...state,
        localLamport: nextLamport,
        tabs: [...state.tabs, { ...incoming, membershipVersion: version }],
        activeTabId: incoming.id,
        capModalPending: null,
      };
    }

    // -------------------------------------------------------
    // CLOSE
    // -------------------------------------------------------
    case 'CLOSE': {
      const target = state.tabs.find((t) => t.id === action.id);
      if (!target) return state;
      // Pinned tabs are exempt from close.
      if (target.pinned) return state;

      const nextLamport = tickLamport(state);

          // Bisect-safety: use explicit tombstone if provided; otherwise
          // synthesize a fallback with 'legacy-dispatcher' actor.
          //
          // LEGACY FALLBACK (Slice 2a bisect-safety seam): dispatchers now
          // construct explicit tombstones (Slice 2b), making this fallback
          // dead code. Kept for safety; can be removed once all callers are
          // confirmed to provide tombstones.
          const tombstone: Tombstone = action.tombstone ?? {
            routeKey: routeKey(target),
            closedAt: Date.now(),
            closedVersion: { counter: nextLamport, actorId: 'legacy-dispatcher' },
          };

      // Push tombstone, bounded.
      const tombstones = [...state.tombstones, tombstone];
      if (tombstones.length > MAX_TOMBSTONES) {
        tombstones.sort((a, b) => a.closedAt - b.closedAt);
        tombstones.splice(0, tombstones.length - MAX_TOMBSTONES);
      }

      const next = state.tabs.filter((t) => t.id !== action.id);
      const nextActive =
        state.activeTabId === action.id
          ? pickNeighbor(state.tabs, action.id)
          : state.activeTabId;

      return {
        ...state,
        tabs: next,
        activeTabId: nextActive,
        tombstones,
        localLamport: nextLamport,
      };
    }

    // -------------------------------------------------------
    // PIN
    // -------------------------------------------------------
    case 'PIN': {
      const target = state.tabs.find((t) => t.id === action.id);
      if (!target) return state;

      const { nextLamport, version } = freshVersion(state);
      return {
        ...state,
        localLamport: nextLamport,
        tabs: state.tabs.map((t) =>
          t.id === action.id
            ? { ...t, pinned: true, pinnedAt: Date.now(), membershipVersion: version }
            : t,
        ),
      };
    }

    // -------------------------------------------------------
    // UNPIN
    // -------------------------------------------------------
    case 'UNPIN': {
      const target = state.tabs.find((t) => t.id === action.id);
      if (!target) return state;

      const { nextLamport, version } = freshVersion(state);
      return {
        ...state,
        localLamport: nextLamport,
        tabs: state.tabs.map((t) =>
          t.id === action.id
            ? { ...t, pinned: false, membershipVersion: version }
            : t,
        ),
      };
    }

    // -------------------------------------------------------
    // ACTIVATE
    // -------------------------------------------------------
    case 'ACTIVATE': {
      const target = state.tabs.find((t) => t.id === action.id);
      if (!target) return state;

      const { nextLamport, version } = freshVersion(state);
      return {
        ...state,
        localLamport: nextLamport,
        activeTabId: action.id,
        tabs: state.tabs.map((t) =>
          t.id === action.id
            ? { ...t, membershipVersion: version }
            : t,
        ),
      };
    }

    // -------------------------------------------------------
    // TOUCH
    // -------------------------------------------------------
    case 'TOUCH': {
      const target = state.tabs.find((t) => t.id === action.id);
      if (!target) return state;

      const { nextLamport, version } = freshVersion(state);
      return {
        ...state,
        localLamport: nextLamport,
        tabs: state.tabs.map((t) =>
          t.id === action.id
            ? { ...t, lastAccessedAt: action.at, membershipVersion: version }
            : t,
        ),
      };
    }

    // -------------------------------------------------------
    // MOVE — reorder a tab within its group (pinned or normal)
    // -------------------------------------------------------
    case 'MOVE': {
      const target = state.tabs.find((t) => t.id === action.id);
      if (!target) return state;

      // Sort key for the group: pinnedAt for pinned, openedAt for normal.
      // Falls back to openedAt for legacy pinned tabs that lack pinnedAt.
      const sortKey = (t: Tab): number =>
        t.pinned ? (t.pinnedAt ?? t.openedAt) : t.openedAt;

      // Build the same-group list, sorted by the group's key (with id
      // as tie-breaker, matching orderForBar).
      const sameGroup = state.tabs
        .filter((t) => t.pinned === target.pinned)
        .slice()
        .sort(
          (a, b) =>
            sortKey(a) - sortKey(b) ||
            (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
        );

      const fromIndex = sameGroup.findIndex((t) => t.id === action.id);
      if (fromIndex === -1) return state;

      // Clamp toIndex to the valid range. If the move is a no-op, return
      // the same state without ticking Lamport — the user didn't change
      // anything, so the version must stay stable.
      const toIndex = Math.max(
        0,
        Math.min(action.toIndex, sameGroup.length - 1),
      );
      if (fromIndex === toIndex) return state;

      const order = sameGroup.filter((t) => t.id !== action.id);
      order.splice(toIndex, 0, target);
      const before = order[toIndex - 1];
      const after = order[toIndex + 1];

      const moved =
        before && after
          ? (sortKey(before) + sortKey(after)) / 2
          : before
            ? sortKey(before) + 1
            : sortKey(after) - 1;

      const keys = new Map<TabId, number>();
      if ((!before || sortKey(before) < moved) && (!after || moved < sortKey(after))) {
        keys.set(target.id, moved);
      } else {
        // Equal or adjacent timestamps leave no room between neighbours: space them out again.
        let previous = -Infinity;
        for (const t of order) {
          const own = t !== target ? sortKey(t) : before ? sortKey(before) : sortKey(after) - 1;
          previous = Math.max(own, previous + 1);
          if (previous !== sortKey(t)) keys.set(t.id, previous);
        }
      }

      const { nextLamport, version } = freshVersion(state);
      return {
        ...state,
        localLamport: nextLamport,
        tabs: state.tabs.map((t) => {
          const key = keys.get(t.id);
          if (key === undefined) return t;
          return {
            ...t,
            ...(t.pinned ? { pinnedAt: key } : { openedAt: key }),
            membershipVersion: version,
          };
        }),
      };
    }

    // -------------------------------------------------------
    // REPLACE_ALL — Lamport + tombstone merge (§2.3)
    // -------------------------------------------------------
    case 'REPLACE_ALL': {
      const remote = action.state;

      // Build lookup maps.
      const localByRoute = new Map<string, Tab>();
      for (const t of state.tabs) localByRoute.set(routeKey(t), t);

      const localTombstones = new Map<string, Tombstone>();
      for (const tb of state.tombstones) localTombstones.set(tb.routeKey, tb);

      const remoteByRoute = new Map<string, Tab>();
      for (const t of remote.tabs) remoteByRoute.set(routeKey(t), t);

      const remoteTombstones = new Map<string, Tombstone>();
      for (const tb of remote.tombstones) remoteTombstones.set(tb.routeKey, tb);

      // Capture local active position BEFORE removal for neighbor selection.
      const localActiveIdx = state.activeTabId
        ? state.tabs.findIndex((t) => t.id === state.activeTabId)
        : -1;
      const localActiveId = state.activeTabId;

      // 1a. Walk remote tabs in remote order.
      const merged: Tab[] = [];
      for (const R of remote.tabs) {
        const rk = routeKey(R);
        const localTb = localTombstones.get(rk);
        const remoteTb = remoteTombstones.get(rk);

        // Tombstone strictly dominates an open whose membershipVersion it exceeds.
        if (localTb && compareLamport(localTb.closedVersion, R.membershipVersion) > 0) continue;
        if (remoteTb && compareLamport(remoteTb.closedVersion, R.membershipVersion) > 0) continue;

        const local = localByRoute.get(rk);
        if (local) {
          // Collapse to local entry — local id / label win. The order of the same tab follows
          // the newer version, or this window would write an old order back over a reorder.
          const reordered =
            local.id === R.id && compareLamport(R.membershipVersion, local.membershipVersion) > 0;
          merged.push({
            ...local,
            ...(reordered ? { openedAt: R.openedAt, pinnedAt: R.pinnedAt } : {}),
            membershipVersion: maxLamport(local.membershipVersion, R.membershipVersion),
          });
        } else {
          merged.push(R);
        }
      }

      // 1b. Walk local tabs in local order for tabs not yet included.
      for (const L of state.tabs) {
        if (merged.some((m) => m.id === L.id)) continue;
        const rk = routeKey(L);
        const remoteTb = remoteTombstones.get(rk);

        // Remote tombstone dominates local open → drop L.
        if (remoteTb && compareLamport(remoteTb.closedVersion, L.membershipVersion) > 0) continue;

        merged.push(L);
      }

      // 2. Merge tombstones (union by routeKey, strict-max by Lamport, bounded).
      const mergedTombstones = unionTombstones(state.tombstones, remote.tombstones);

      // 3. Resolve activeTabId window-locally.
      const nextActive = resolveActiveAfterMerge(
        localActiveId,
        localActiveIdx,
        state.tabs,
        merged,
      );

      // 4. Merge lastSeenByActor per-actor.
      const mergedLastSeen = mergeLastSeenByActor(
        state.lastSeenByActor,
        remote.lastSeenByActor,
      );

      // 5. Tick localLamport to dominate incoming counter.
      const nextLamport = Math.max(state.localLamport, remote.localLamport) + 1;

      // 6. Preserve local capModalPending.
      return {
        ...state,
        tabs: merged,
        activeTabId: nextActive,
        tombstones: mergedTombstones,
        lastSeenByActor: mergedLastSeen,
        localLamport: nextLamport,
        capModalPending: state.capModalPending,
      };
    }

    // -------------------------------------------------------
    // CLEAR
    // -------------------------------------------------------
    case 'CLEAR':
      return INITIAL_TABS_STATE;

    // -------------------------------------------------------
    // SEED
    // -------------------------------------------------------
    case 'SEED':
      return {
        tabs: action.tabs,
        activeTabId: action.tabs[0]?.id ?? null,
        capModalPending: null,
        tombstones: [],
        lastSeenByActor: {},
        localLamport: 1,
      };

    // -------------------------------------------------------
    // REOPEN_LAST_CLOSED (stub)
    // -------------------------------------------------------
    case 'REOPEN_LAST_CLOSED':
      return state;

    // -------------------------------------------------------
    // CAP_REJECTED / CAP_RESOLVED
    // -------------------------------------------------------
    case 'CAP_REJECTED':
      return { ...state, capModalPending: action.pendingTab };

    case 'CAP_RESOLVED':
      return { ...state, capModalPending: null };
  }
}

/** Re-export for tests that don't want a second import. */
export { INITIAL_TABS_STATE, sameRoute, pickNeighbor };
