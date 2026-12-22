'use client';

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useReducer,
  useRef,
} from 'react';
import { reducer, INITIAL_TABS_STATE, sameRoute } from './reducer';
import { readPersisted, writePersisted, clearPersisted } from './persistence';
import { clearSetupVisits } from './setupRecents';
import { postBroadcast, SENDER_ID, getChannelCtor } from './broadcast';
import { pushToRing, popFromRing, clearRing } from './reopenRing';
import type { DispatcherWrappers, HydrateInput } from './dispatchers';
import type {
  TabsAction,
  TabsConfig,
  TabsState,
  Tab,
  TabId,
  TabsPersistedShape,
  Tombstone,
} from './types';

// ---------------------------------------------------------------
// Inline helpers (duplicated from dispatchers.ts to achieve
// stable callback identity without read-through on state)
// ---------------------------------------------------------------

function newTabId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) {
    return crypto.randomUUID();
  }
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

function routeKey(
  t: Pick<Tab, 'kind' | 'appName' | 'tabSlug' | 'componentKey'>,
): string {
  return `${t.kind}|${t.appName}|${t.tabSlug}|${t.componentKey}`;
}

// ---------------------------------------------------------------
// Context
// ---------------------------------------------------------------

export interface TabsContextValue extends DispatcherWrappers {
  state: TabsState;
  dispatch: (action: TabsAction) => void;
}

const TabsContext = createContext<TabsContextValue | null>(null);

export interface TabsProviderProps {
  config: TabsConfig;
  children: React.ReactNode;
}

// ---------------------------------------------------------------
// Broadcast envelope (mirrors broadcast.ts)
// ---------------------------------------------------------------
interface Envelope {
  sender: string;
  payload: TabsPersistedShape;
}

// ---------------------------------------------------------------
// TabsProvider
// ---------------------------------------------------------------

export function TabsProvider({ config, children }: TabsProviderProps) {
  const [state, baseDispatch] = useReducer(reducer, INITIAL_TABS_STATE);

  // Mutable refs for stable dispatchers and effect guards
  // Stable dispatcher pattern: keep these refs in sync on every render
  // so callbacks always read fresh state without changing identity.
  const stateRef = useRef<TabsState>(state);
  // eslint-disable-next-line react-hooks/refs -- stable dispatcher pattern
  stateRef.current = state;
  const configRef = useRef<TabsConfig>(config);
  // eslint-disable-next-line react-hooks/refs -- stable dispatcher pattern
  configRef.current = config;
  const hydratedRef = useRef(false);
  const suppressNextPublishRef = useRef(false);
  /** Skips the N publish attempts that immediately follow hydration.
   *  Set to 2 in the hydration effect: one for the initial (empty-state)
   *  publish and one for the SEED/REPLACE_ALL commit. */
  const skipPublishCountRef = useRef(0);
  const localLamportRef = useRef(state.localLamport);
  // eslint-disable-next-line react-hooks/refs -- stable dispatcher pattern
  localLamportRef.current = state.localLamport;
  /** Per-instance sender ID — stable across the provider's lifetime.
   *  Defaults to the shared SENDER_ID but can be overridden per instance
   *  for multi-window tests. */
  const senderIdRef = useRef(SENDER_ID);

  // -----------------------------------------------------------
  // Hydration effect — load persisted shape once on mount
  // -----------------------------------------------------------
  useEffect(() => {
    const { shape } = readPersisted(configRef.current.storageKey);
    if (shape) {
      baseDispatch({ type: 'REPLACE_ALL', state: shape });
    } else {
      baseDispatch({ type: 'SEED', tabs: configRef.current.pinnedSeed });
    }
    // Skip the next two publish attempts:
    //   1. The publish effect that fires in this same effect tick
    //      (carrying the empty initial state).
    //   2. The publish effect that fires after the SEED/REPLACE_ALL
    //      re-render commits.
    skipPublishCountRef.current = 2;
    hydratedRef.current = true;
  }, []);

  // -----------------------------------------------------------
  // Persist on commit
  // -----------------------------------------------------------
  useEffect(() => {
    writePersisted(
      configRef.current.storageKey,
      {
        schemaVersion: 'v2',
        tabs: state.tabs,
        activeTabId: state.activeTabId,
        tombstones: state.tombstones,
        lastSeenByActor: state.lastSeenByActor,
        localLamport: state.localLamport,
      },
      { exemptPinned: configRef.current.cap.exemptPinned },
    );
  }, [
    state.tabs,
    state.activeTabId,
    state.tombstones,
    state.lastSeenByActor,
    state.localLamport,
  ]);

  // -----------------------------------------------------------
  // Publish effect — broadcast state changes to other windows
  // -----------------------------------------------------------
  useEffect(() => {
    // Skip hydration-induced publishes (counter-based)
    if (skipPublishCountRef.current > 0) {
      skipPublishCountRef.current--;
      return;
    }
    // Skip the commit that immediately follows a remote REPLACE_ALL
    if (suppressNextPublishRef.current) {
      suppressNextPublishRef.current = false;
      return;
    }
    postBroadcast(
      configRef.current.broadcastChannel,
      {
        schemaVersion: 'v2',
        tabs: state.tabs,
        activeTabId: state.activeTabId,
        tombstones: state.tombstones,
        // Include publisher's own counter so receivers can record
        // they have seen this sender's latest state (per-actor stale drop).
        lastSeenByActor: {
          ...state.lastSeenByActor,
          [senderIdRef.current]: localLamportRef.current,
        },
        localLamport: localLamportRef.current,
      },
      senderIdRef.current,
    );
  // lastSeenByActor intentionally excluded: it changes on every remote
  // merge and should not trigger a republish. The publish payload still
  // carries it (spread from state).
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    state.tabs,
    state.activeTabId,
    state.tombstones,
    state.localLamport,
  ]);

  // -----------------------------------------------------------
  // Broadcast listener — custom listener with per-actor stale
  // drop, sender-id guard, and suppression
  // -----------------------------------------------------------
  useEffect(() => {
    const channelName = configRef.current.broadcastChannel;
    const Ctor = getChannelCtor();
    if (!Ctor) return;

    const bc = new Ctor(channelName);

    // Per-instance coalescer state
    let lastDispatchAt = 0;
    let lastPayloadString = '';

    const handler = (event: MessageEvent<unknown> | { data: unknown }) => {
      const envelope = event.data as Envelope;
      if (!envelope || !envelope.sender || !envelope.payload) return;

      // Sender-id guard — drop self-echoes
      if (envelope.sender === senderIdRef.current) return;

      // Hydration guard
      if (!hydratedRef.current) return;

      // Per-actor stale drop
      const senderId = envelope.sender;
      const senderCounter = envelope.payload.localLamport;
      const myLastForSender =
        stateRef.current.lastSeenByActor[senderId] ?? 0;
      if (senderCounter <= myLastForSender) return;

      // Coalesce identical payloads within COALESCE_MS
      const payloadString = JSON.stringify(envelope.payload);
      const now = Date.now();
      if (payloadString === lastPayloadString && now - lastDispatchAt < 50) {
        return;
      }
      lastDispatchAt = now;
      lastPayloadString = payloadString;

      // Suppress publish for the resulting REPLACE_ALL commit
      suppressNextPublishRef.current = true;
      baseDispatch({ type: 'REPLACE_ALL', state: envelope.payload });
    };

    bc.addEventListener('message', handler);
    return () => {
      bc.removeEventListener('message', handler);
      bc.close();
    };
  }, []);

  // -----------------------------------------------------------
  // Stable dispatchers — useCallback keyed on [baseDispatch]
  // only; read fresh state from stateRef.current
  // -----------------------------------------------------------

  const openTabOrFocus = useCallback(
    (
      input: Omit<
        Tab,
        'id' | 'openedAt' | 'lastAccessedAt' | 'membershipVersion'
      >,
    ): void => {
      const fresh = stateRef.current;
      const cfg = configRef.current;

      // Reuse check: if a tab with the same route already exists,
      // dispatch TOUCH + ACTIVATE instead of opening a new one.
      const existing = fresh.tabs.find((t) =>
        sameRoute(t, input as Tab),
      );
      if (existing) {
        const now = Date.now();
        baseDispatch({ type: 'TOUCH', id: existing.id, at: now });
        baseDispatch({ type: 'ACTIVATE', id: existing.id });
        return;
      }

      // Cap check
      const countable = cfg.cap.exemptPinned
        ? fresh.tabs.filter((t) => !t.pinned).length
        : fresh.tabs.length;

      if (countable >= cfg.cap.max) {
        const nextLamport = fresh.localLamport + 1;
        baseDispatch({
          type: 'CAP_REJECTED',
          pendingTab: buildTabWithId(input, senderIdRef.current, nextLamport),
        });
        return;
      }

      const nextLamport = fresh.localLamport + 1;
      baseDispatch({
        type: 'OPEN',
        tab: buildTabWithId(input, senderIdRef.current, nextLamport),
      });
    },
    [baseDispatch],
  );

  const closeTab = useCallback(
    (id: TabId): void => {
      const fresh = stateRef.current;
      const target = fresh.tabs.find((t) => t.id === id);
      if (!target || target.pinned) return;

      pushToRing(target);

      const nextLamport = fresh.localLamport + 1;
      const tombstone: Tombstone = {
        routeKey: routeKey(target),
        closedAt: Date.now(),
        closedVersion: { counter: nextLamport, actorId: senderIdRef.current },
      };

      baseDispatch({ type: 'CLOSE', id, tombstone });
    },
    [baseDispatch],
  );

  const pinTab = useCallback(
    (id: TabId): void => {
      baseDispatch({ type: 'PIN', id });
    },
    [baseDispatch],
  );

  const unpinTab = useCallback(
    (id: TabId): void => {
      baseDispatch({ type: 'UNPIN', id });
    },
    [baseDispatch],
  );

  const activateTab = useCallback(
    (id: TabId): void => {
      const now = Date.now();
      baseDispatch({ type: 'TOUCH', id, at: now });
      baseDispatch({ type: 'ACTIVATE', id });
    },
    [baseDispatch],
  );

  const reopenLastClosed = useCallback((): void => {
    const fresh = stateRef.current;
    const last = popFromRing();
    if (!last) return;

    const now = Date.now();
    const nextLamport = fresh.localLamport + 1;

    baseDispatch({
      type: 'OPEN',
      tab: {
        ...last,
        lastAccessedAt: now,
        pinned: false,
        membershipVersion: { counter: nextLamport, actorId: senderIdRef.current },
      },
    });
  }, [baseDispatch]);

  const clear = useCallback((): void => {
    clearRing();
    clearPersisted(configRef.current.storageKey);
    clearSetupVisits();
    baseDispatch({ type: 'CLEAR' });
  }, [baseDispatch]);

  const hydrate = useCallback(
    (input: HydrateInput): void => {
      if (input.kind === 'from-storage') {
        if (input.shape) {
          baseDispatch({ type: 'REPLACE_ALL', state: input.shape });
        } else {
          baseDispatch({ type: 'SEED', tabs: configRef.current.pinnedSeed });
        }
      } else {
        baseDispatch({ type: 'SEED', tabs: configRef.current.pinnedSeed });
      }
    },
    [baseDispatch],
  );

  const moveTab = useCallback(
    (id: TabId, toIndex: number): void => {
      baseDispatch({ type: 'MOVE', id, toIndex });
    },
    [baseDispatch],
  );

  const closeAppTabs = useCallback(
    (appName: string): number => {
      const fresh = stateRef.current;
      const ids = fresh.tabs
        .filter((t) => t.appName === appName && !t.pinned)
        .map((t) => t.id);
      const now = Date.now();
      for (const id of ids) {
        const target = fresh.tabs.find((t) => t.id === id);
        if (!target || target.pinned) continue;
        const nextLamport = fresh.localLamport + 1;
        baseDispatch({
          type: 'CLOSE',
          id,
          tombstone: {
            routeKey: `${target.kind}|${target.appName}|${target.tabSlug}|${target.componentKey}`,
            closedAt: now,
            closedVersion: { counter: nextLamport, actorId: SENDER_ID },
          },
        });
      }
      return ids.length;
    },
    [baseDispatch],
  );

  const openAppTabs = useCallback(
    (
      inputs: Omit<
        Tab,
        'id' | 'openedAt' | 'lastAccessedAt' | 'membershipVersion'
      >[],
    ): { opened: number; rejected: boolean } => {
      const fresh = stateRef.current;
      const cfg = configRef.current;
      if (inputs.length === 0) return { opened: 0, rejected: false };

      const countable = cfg.cap.exemptPinned
        ? fresh.tabs.filter((t) => !t.pinned).length
        : fresh.tabs.length;
      const nonPinnedToOpen = inputs.filter((i) => !i.pinned).length;
      const available = cfg.cap.max - countable;

      if (nonPinnedToOpen > available) {
        const nextLamport = fresh.localLamport + 1;
        baseDispatch({
          type: 'CAP_REJECTED',
          pendingTab: {
            ...inputs[0],
            id: `pending-${Date.now()}-${Math.random().toString(36).slice(2)}`,
            openedAt: Date.now(),
            lastAccessedAt: Date.now(),
            membershipVersion: { counter: nextLamport, actorId: SENDER_ID },
          },
        });
        return { opened: 0, rejected: true };
      }

      for (const input of inputs) {
        const existing = fresh.tabs.find((t) =>
          sameRoute(t, input as Tab),
        );
        if (existing) {
          const now = Date.now();
          baseDispatch({ type: 'TOUCH', id: existing.id, at: now });
          baseDispatch({ type: 'ACTIVATE', id: existing.id });
          continue;
        }
        const nextLamport = fresh.localLamport + 1;
        baseDispatch({
          type: 'OPEN',
          tab: {
            ...input,
            openedFrom: 'launcher',
            id: `tab-${Date.now()}-${Math.random().toString(36).slice(2)}`,
            openedAt: Date.now(),
            lastAccessedAt: Date.now(),
            membershipVersion: { counter: nextLamport, actorId: SENDER_ID },
          },
        });
      }
      return { opened: inputs.length, rejected: false };
    },
    [baseDispatch],
  );

  // -----------------------------------------------------------
  // Context value
  // -----------------------------------------------------------

  const dispatch = useCallback(
    (action: TabsAction) => baseDispatch(action),
    [],
  );

  const value = useMemo<TabsContextValue>(
    () => ({
      state,
      dispatch,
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
    }),
    [
      state,
      dispatch,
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
    ],
  );

  return React.createElement(
    TabsContext.Provider,
    { value },
    children,
  );
}

// ---------------------------------------------------------------
// Hook
// ---------------------------------------------------------------

export function useTabs(): TabsContextValue {
  const ctx = useContext(TabsContext);
  if (!ctx) {
    throw new Error('useTabs must be used inside <TabsProvider>.');
  }
  return ctx;
}
