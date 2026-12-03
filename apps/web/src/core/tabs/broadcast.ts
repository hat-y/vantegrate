import type { TabsPersistedShape } from './types';

const COALESCE_MS = 50;
export let SENDER_ID =
  typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `sender-${Math.random().toString(36).slice(2)}`;

export function _setSenderIdForTest(id: string): void {
  SENDER_ID = id;
}

const SIDE_CHANNEL_PREFIX = '__tabs_broadcast_side__';

export interface BroadcastListener {
  (payload: TabsPersistedShape): void;
}

export interface BroadcastChannelLike {
  postMessage(message: unknown): void;
  addEventListener(
    type: 'message',
    listener: (event: { data: unknown }) => void,
  ): void;
  removeEventListener(
    type: 'message',
    listener: (event: { data: unknown }) => void,
  ): void;
  close(): void;
}

export type BroadcastChannelCtor = new (
  name: string,
) => BroadcastChannelLike;

export type StorageLike =
  | {
      setItem(key: string, value: string): void;
      removeItem(key: string): void;
    }
  | undefined;

let _broadcastChannelCtor: BroadcastChannelCtor | null | undefined = undefined;

export function _setBroadcastChannelCtorForTest(
  ctor: BroadcastChannelCtor | null,
): void {
  _broadcastChannelCtor = ctor;
}

let _storageForTest: StorageLike = undefined;

export function _setStorageForTest(s: StorageLike): void {
  _storageForTest = s;
}

function getStorage(): StorageLike {
  if (_storageForTest !== undefined) return _storageForTest;
  if (typeof localStorage === 'undefined') return undefined;
  return localStorage as unknown as StorageLike;
}

export function getChannelCtor(): BroadcastChannelCtor | undefined {
  if (_broadcastChannelCtor !== undefined) {
    return _broadcastChannelCtor === null ? undefined : _broadcastChannelCtor;
  }
  const Global = (globalThis as { BroadcastChannel?: unknown }).BroadcastChannel;
  if (typeof Global === 'function') {
    return Global as unknown as BroadcastChannelCtor;
  }
  return undefined;
}

let lastDispatchAt = 0;
let lastPayloadString = '';

function withGuards(
  onMessage: BroadcastListener,
): (envelope: Envelope) => void {
  return (envelope: Envelope) => {
    if (envelope.sender === SENDER_ID) return;
    const payloadString = JSON.stringify(envelope.payload);
    const now = Date.now();
    if (payloadString === lastPayloadString && now - lastDispatchAt < COALESCE_MS) {
      return; // coalesced
    }
    lastDispatchAt = now;
    lastPayloadString = payloadString;
    onMessage(envelope.payload);
  };
}

interface Envelope {
  sender: string;
  payload: TabsPersistedShape;
}

export function attachBroadcastListener(
  channelName: string,
  onMessage: BroadcastListener,
): () => void {
  const Ctor = getChannelCtor();
  if (Ctor) {
    const bc = new Ctor(channelName);
    const listener = (event: { data: unknown }) =>
      withGuards(onMessage)(event.data as Envelope);
    bc.addEventListener('message', listener);
    return () => {
      bc.removeEventListener('message', listener);
      bc.close();
    };
  }
  // Fallback: storage event with a side-channel key.
  const sideKey = SIDE_CHANNEL_PREFIX + channelName;
  const wrapper = (event: Event) => {
    const e = event as StorageEvent;
    if (e.key !== sideKey || !e.newValue) return;
    try {
      const parsed = JSON.parse(e.newValue) as Envelope;
      withGuards(onMessage)(parsed);
    } catch {
      // ignore
    }
  };
  if (typeof window === 'undefined') {
    return () => undefined;
  }
  window.addEventListener('storage', wrapper);
  void getStorage(); // storage is unused in the listener wrapper; sender-id lives in SENDER_ID
  return () => {
    if (typeof window !== 'undefined') {
      window.removeEventListener('storage', wrapper);
    }
  };
}

export function postBroadcast(
  channelName: string,
  payload: TabsPersistedShape,
  senderId?: string,
): void {
  const envelope: Envelope = { sender: senderId ?? SENDER_ID, payload };
  const Ctor = getChannelCtor();
  if (Ctor) {
    const bc = new Ctor(channelName);
    bc.postMessage(envelope);
    bc.close();
    return;
  }
  // Fallback: write to the side-channel key with a transient remove.
  const storage = getStorage();
  if (!storage) return;
  const sideKey = SIDE_CHANNEL_PREFIX + channelName;
  try {
    storage.setItem(sideKey, JSON.stringify(envelope));
    setTimeout(() => {
      try {
        storage.removeItem(sideKey);
      } catch {
        // ignore
      }
    }, COALESCE_MS);
  } catch {
    // ignore
  }
}

export function _getSenderIdForTest(): string {
  return SENDER_ID;
}

export function _resetCoalesceForTest(): void {
  lastDispatchAt = 0;
  lastPayloadString = '';
}
