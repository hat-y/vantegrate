import { reducer, sameRoute, routeKey } from './reducer';
import { pushToRing, popFromRing, clearRing } from './reopenRing';
import { clearPersisted } from './persistence';
import { SENDER_ID } from './broadcast';
import type {
  Tab,
  TabId,
  TabsAction,
  TabsConfig,
  TabsState,
  Tombstone,
} from './types';

export type HydrateInput =
  | { kind: 'from-storage'; shape: TabsState | null }
  | { kind: 'seed' };

export interface DispatcherWrappers {
  openTabOrFocus: (tab: Omit<Tab, 'id' | 'openedAt' | 'lastAccessedAt' | 'membershipVersion'>) => void;
  openAppTabs: (
    tabs: Omit<Tab, 'id' | 'openedAt' | 'lastAccessedAt' | 'membershipVersion'>[],
  ) => { opened: number; rejected: boolean };
  closeTab: (id: TabId) => void;
  closeAppTabs: (appName: string) => number;
  pinTab: (id: TabId) => void;
  unpinTab: (id: TabId) => void;
  moveTab: (id: TabId, toIndex: number) => void;
  activateTab: (id: TabId) => void;
  reopenLastClosed: () => void;
  clear: () => void;
  hydrate: (input: HydrateInput) => void;
}

function newTabId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) {
    return crypto.randomUUID();
  }
  // Deterministic but unique fallback.
  return `tab-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function buildTabWithId(
  input: Omit<Tab, 'id' | 'openedAt' | 'lastAccessedAt' | 'membershipVersion'>,
  actorId: string,
  lamportCounter: number,
): Tab {
  const now = Date.now();
  return {
    ...input,
    id: newTabId(),
    openedAt: now,
    lastAccessedAt: now,
    membershipVersion: { counter: lamportCounter, actorId },
  };
}

export function buildDispatchers(
  state: TabsState,
  config: TabsConfig,
  baseDispatch: (action: TabsAction) => void,
): DispatcherWrappers {
  const openTabOrFocus = (
    input: Omit<Tab, 'id' | 'openedAt' | 'lastAccessedAt' | 'membershipVersion'>,
  ): void => {
    const existing = state.tabs.find((t) => sameRoute(t, input as Tab));
    if (existing) {
      const now = Date.now();
      baseDispatch({ type: 'TOUCH', id: existing.id, at: now });
      baseDispatch({ type: 'ACTIVATE', id: existing.id });
      return;
    }

    // Countable tab count: if exemptPinned, only non-pinned count toward cap.
    const countable = config.cap.exemptPinned
      ? state.tabs.filter((t) => !t.pinned).length
      : state.tabs.length;

    if (countable >= config.cap.max) {
      const nextLamport = state.localLamport + 1;
      baseDispatch({
        type: 'CAP_REJECTED',
        pendingTab: buildTabWithId(input, SENDER_ID, nextLamport),
      });
      return;
    }

    const nextLamport = state.localLamport + 1;
    baseDispatch({
      type: 'OPEN',
      tab: buildTabWithId(input, SENDER_ID, nextLamport),
    });
  };

  const closeTab = (id: TabId): void => {
    const target = state.tabs.find((t) => t.id === id);
    if (!target || target.pinned) return;

    pushToRing(target);

    // Construct an explicit tombstone with closedVersion that strictly
    // dominates the closed tab's membershipVersion.
    const nextLamport = state.localLamport + 1;
    const tombstone: Tombstone = {
      routeKey: routeKey(target),
      closedAt: Date.now(),
      closedVersion: { counter: nextLamport, actorId: SENDER_ID },
    };

    baseDispatch({ type: 'CLOSE', id, tombstone });
  };

  const moveTab = (id: TabId, toIndex: number): void => {
    baseDispatch({ type: 'MOVE', id, toIndex });
  };

  /**
   * Close every non-pinned tab that belongs to the given app.
   * Pinned tabs (including the Dashboard seed) are skipped — same
   * rule as `closeTab`. Pairs with `openAppTabs`: the user can
   * open all of Sellium and later close all of Sellium from the
   * App Launcher.
   *
   * Reads the state snapshot once and issues the CLOSE dispatches
   * in one synchronous pass, so the reducer sees a stable target
   * set (no mid-loop race with another tab being closed/reopened).
   */
  const closeAppTabs = (appName: string): number => {
    const ids = state.tabs
      .filter((t) => t.appName === appName && !t.pinned)
      .map((t) => t.id);
    for (const id of ids) {
      closeTab(id);
    }
    return ids.length;
  };

  /**
   * Bulk open — used by the App Launcher's "Abrir todas" action.
   * All inputs are stamped with `openedFrom: 'launcher'` so the
   * workspace tab bar can paint a temporary "newly opened" highlight.
   *
   * If there isn't enough room under the cap for every non-pinned
   * tab in the batch, the whole batch is rejected and the
   * `CapFullModal` is shown (dispatched via CAP_REJECTED with the
   * first tab as the pending). This matches the user-story
   * scenario "either all or none".
   */
  const openAppTabs = (
    inputs: Omit<Tab, 'id' | 'openedAt' | 'lastAccessedAt' | 'membershipVersion'>[],
  ): { opened: number; rejected: boolean } => {
    if (inputs.length === 0) return { opened: 0, rejected: false };

    // Pre-check cap for non-pinned inputs.
    const countable = config.cap.exemptPinned
      ? state.tabs.filter((t) => !t.pinned).length
      : state.tabs.length;
    const nonPinnedToOpen = inputs.filter((i) => !i.pinned).length;
    const available = config.cap.max - countable;

    if (nonPinnedToOpen > available) {
      const nextLamport = state.localLamport + 1;
      baseDispatch({
        type: 'CAP_REJECTED',
        pendingTab: buildTabWithId(inputs[0], SENDER_ID, nextLamport),
      });
      return { opened: 0, rejected: true };
    }

    for (const input of inputs) {
      openTabOrFocus({ ...input, openedFrom: 'launcher' });
    }
    return { opened: inputs.length, rejected: false };
  };

  const pinTab = (id: TabId): void => {
    baseDispatch({ type: 'PIN', id });
  };

  const unpinTab = (id: TabId): void => {
    baseDispatch({ type: 'UNPIN', id });
  };

  const activateTab = (id: TabId): void => {
    const now = Date.now();
    baseDispatch({ type: 'TOUCH', id, at: now });
    baseDispatch({ type: 'ACTIVATE', id });
  };

  const reopenLastClosed = (): void => {
    const last = popFromRing();
    if (!last) return;

    // Dispatch OPEN directly with the original id / openedAt / label
    // from the ring entry, plus a fresh membershipVersion.
    // Bypass openTabOrFocus to avoid double-reuse (the reducer's OPEN
    // reuse branch handles same-route collapse).
    const now = Date.now();
    const nextLamport = state.localLamport + 1;

    baseDispatch({
      type: 'OPEN',
      tab: {
        ...last,
        lastAccessedAt: now,
        pinned: false,
        membershipVersion: { counter: nextLamport, actorId: SENDER_ID },
      },
    });
  };

  const clear = (): void => {
    clearRing();
    clearPersisted(config.storageKey);
    baseDispatch({ type: 'CLEAR' });
  };

  const hydrate = (input: HydrateInput): void => {
    if (input.kind === 'from-storage') {
      if (input.shape) {
        baseDispatch({ type: 'REPLACE_ALL', state: input.shape });
      } else {
        baseDispatch({ type: 'SEED', tabs: config.pinnedSeed });
      }
    } else {
      baseDispatch({ type: 'SEED', tabs: config.pinnedSeed });
    }
  };

  return {
    openTabOrFocus,
    openAppTabs,
    closeTab,
    closeAppTabs,
    pinTab,
    unpinTab,
    moveTab,
    activateTab,
    reopenLastClosed,
    clear,
    hydrate,
  };
}

// Re-export reducer for TabsProvider convenience (avoids an extra import).
export { reducer };
