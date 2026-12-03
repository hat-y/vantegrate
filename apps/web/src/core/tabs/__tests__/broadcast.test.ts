

import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  attachBroadcastListener,
  postBroadcast,
  _setBroadcastChannelCtorForTest,
  _setStorageForTest,
  _getSenderIdForTest,
  _resetCoalesceForTest,
  type BroadcastChannelLike,
} from '../broadcast';
import type { TabsPersistedShape } from '../types';

function makeShape(): TabsPersistedShape {
  return {
    schemaVersion: 'v2',
    tabs: [
      {
        id: 'a',
        kind: 'route-resolved',
        appName: 'sellium',
        tabSlug: 'leads',
        componentKey: 'BravikLeadsPage',
        label: 'Leads',
        pinned: false,
        openedAt: 1,
        lastAccessedAt: 1,
        membershipVersion: { counter: 1, actorId: 'test-actor' },
      },
    ],
    activeTabId: 'a',
    tombstones: [],
    lastSeenByActor: {},
    localLamport: 1,
  };
}

interface ChannelRecord {
  name: string;
  posts: unknown[];
  listeners: Set<(event: { data: unknown }) => void>;
  closed: boolean;
}

class TestBroadcastChannel implements BroadcastChannelLike {
  static instances: ChannelRecord[] = [];

  static reset(): void {
    TestBroadcastChannel.instances.length = 0;
  }

  declare private index: number;
  postMessage(msg: unknown): void {
    TestBroadcastChannel.instances[this.index].posts.push(msg);
  }
  addEventListener(
    _type: 'message',
    listener: (event: { data: unknown }) => void,
  ): void {
    TestBroadcastChannel.instances[this.index].listeners.add(listener);
  }
  removeEventListener(
    _type: 'message',
    listener: (event: { data: unknown }) => void,
  ): void {
    TestBroadcastChannel.instances[this.index].listeners.delete(listener);
  }
  close(): void {
    TestBroadcastChannel.instances[this.index].closed = true;
  }
  constructor(name: string) {
    const record: ChannelRecord = {
      name,
      posts: [],
      listeners: new Set(),
      closed: false,
    };
    TestBroadcastChannel.instances.push(record);
    this.index = TestBroadcastChannel.instances.length - 1;
  }
}

function installTestBroadcastChannel(): void {
  TestBroadcastChannel.reset();
  _setBroadcastChannelCtorForTest(TestBroadcastChannel);
}

function installStorageStub(): { store: Map<string, string> } {
  const store = new Map<string, string>();
  _setStorageForTest({
    setItem(k, v) {
      store.set(k, v);
    },
    removeItem(k) {
      store.delete(k);
    },
  });
  return { store };
}

describe('broadcast', () => {
  beforeEach(() => {
    _setBroadcastChannelCtorForTest(null);
    _setStorageForTest(undefined as never);
    _resetCoalesceForTest();
    TestBroadcastChannel.reset();
  });

  it('attachBroadcastListener registers a listener and detaches on cleanup', () => {
    installTestBroadcastChannel();
    const onMessage = vi.fn();
    const detach = attachBroadcastListener('ch', onMessage);

    expect(TestBroadcastChannel.instances).toHaveLength(1);
    expect(TestBroadcastChannel.instances[0].listeners.size).toBe(1);

    detach();
    expect(TestBroadcastChannel.instances[0].closed).toBe(true);
  });

  it('posts received from another window reach the consumer', () => {
    installTestBroadcastChannel();
    const onMessage = vi.fn();
    attachBroadcastListener('ch', onMessage);

    const shape = makeShape();
    // Simulate another window posting to the channel.
    const myListener = (_event: { data: unknown }) => {
      // Find the channel and forward to its listeners with a non-self sender.
      // The listener wrapper already does this; we just emit the message.
    };
    void myListener;
    // Inject a message directly into the listeners set with a non-self sender.
    const listeners = TestBroadcastChannel.instances[0].listeners;
    for (const l of listeners) {
      l({ data: { sender: 'OTHER_TAB', payload: shape } });
    }
    expect(onMessage).toHaveBeenCalledWith(shape);
  });

  it('does NOT dispatch a message from the same sender', () => {
    installTestBroadcastChannel();
    const onMessage = vi.fn();
    attachBroadcastListener('ch', onMessage);
    const sid = _getSenderIdForTest();
    const listeners = TestBroadcastChannel.instances[0].listeners;
    for (const l of listeners) {
      l({ data: { sender: sid, payload: makeShape() } });
    }
    expect(onMessage).not.toHaveBeenCalled();
  });

  it('coalesces identical payloads within 50 ms', () => {
    installTestBroadcastChannel();
    const onMessage = vi.fn();
    attachBroadcastListener('ch', onMessage);
    const listeners = TestBroadcastChannel.instances[0].listeners;
    const shape = makeShape();
    // Two identical payloads back-to-back within the same tick.
    for (const l of listeners) {
      l({ data: { sender: 'A', payload: shape } });
    }
    for (const l of listeners) {
      l({ data: { sender: 'B', payload: shape } });
    }
    // Only the first should reach the consumer.
    expect(onMessage).toHaveBeenCalledTimes(1);
  });

  it('different payloads within the coalesce window DO both reach the consumer', () => {
    installTestBroadcastChannel();
    const onMessage = vi.fn();
    attachBroadcastListener('ch', onMessage);
    const listeners = TestBroadcastChannel.instances[0].listeners;
    const a = makeShape();
    const b = { ...makeShape(), activeTabId: 'b' };
    for (const l of listeners) {
      l({ data: { sender: 'A', payload: a } });
    }
    for (const l of listeners) {
      l({ data: { sender: 'B', payload: b } });
    }
    expect(onMessage).toHaveBeenCalledTimes(2);
  });

  it('postBroadcast constructs a short-lived channel and posts once', () => {
    installTestBroadcastChannel();
    postBroadcast('ch', makeShape());
    // One channel was created (post) and closed.
    expect(TestBroadcastChannel.instances.length).toBeGreaterThanOrEqual(1);
    const lastIndex = TestBroadcastChannel.instances.length - 1;
    expect(TestBroadcastChannel.instances[lastIndex].posts).toHaveLength(1);
    expect(TestBroadcastChannel.instances[lastIndex].closed).toBe(true);
    const env = TestBroadcastChannel.instances[lastIndex].posts[0] as {
      sender: string;
      payload: TabsPersistedShape;
    };
    expect(env.sender).toBe(_getSenderIdForTest());
  });

  describe('storage-event fallback', () => {
    it('attachBroadcastListener with no BroadcastChannel registers a storage event', () => {
      _setBroadcastChannelCtorForTest(null);
      installStorageStub();
      const addListener = vi.fn();
      const removeListener = vi.fn();
      vi.stubGlobal('window', {
        addEventListener: addListener,
        removeEventListener: removeListener,
      });
      const onMessage = vi.fn();
      const detach = attachBroadcastListener('ch', onMessage);
      expect(addListener).toHaveBeenCalledWith('storage', expect.any(Function));
      detach();
      expect(removeListener).toHaveBeenCalledWith('storage', expect.any(Function));
    });

    it('postBroadcast writes the envelope to the side-channel key', () => {
      _setBroadcastChannelCtorForTest(null);
      const { store } = installStorageStub();
      postBroadcast('ch', makeShape());
      const sideKey = '__tabs_broadcast_side__ch';
      expect(store.has(sideKey)).toBe(true);
    });
  });
});
