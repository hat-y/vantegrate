'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { readMessages, sendMessage, type ChatMessage, type Failure } from './api';
import { nextPollDelay } from './polling';
import { randomId } from './storage';

export interface Pending {
  /** Also the `Idempotency-Key`: a retry is the same message. */
  id: string;
  text: string;
  at: string;
  state: 'sending' | 'sent' | 'failed';
  serverId?: string;
  failure?: Failure;
  retryAfter?: number;
  session: string;
  name: string;
  /** How many messages had been read when it was first sent. */
  after: number;
  /** Its lost answer was already asked about again. */
  settled?: boolean;
}

/** What ends the conversation, for good or until the visitor starts again. */
export type Stop = 'closed' | 'blocked' | 'session';

const isStop = (f: Failure): f is Stop => f === 'closed' || f === 'blocked' || f === 'session';
/** Pages read in one go; the next read carries on. */
const MAX_PAGES = 20;

/** The messages of one session: what the server has, what is on its way, and the reads. */
export function useThread(
  channelKey: string,
  sessionId: string | null,
  open: boolean,
  onNameRefused: (text: string) => void,
) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [pending, setPending] = useState<Pending[]>([]);
  const [stop, setStop] = useState<Stop | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [waitsForPerson, setWaitsForPerson] = useState(false);
  /** Bumped to read at once. */
  const [wake, setWake] = useState(0);
  const cursor = useRef<string | null>(null);
  const activity = useRef<number | null>(null);
  const current = useRef(sessionId);
  const reading = useRef<Promise<boolean | null> | null>(null);

  const touch = (at: number) => {
    activity.current = Math.max(activity.current ?? 0, at);
  };

  /** Reads what is new: whether anything came, or `null` when there is nothing left to read. */
  const read = useCallback(async (): Promise<boolean | null> => {
    const session = current.current;
    if (!session) return false;
    let added = false;
    for (let page = 0; page < MAX_PAGES; page++) {
      const result = await readMessages(channelKey, session, cursor.current);
      if (current.current !== session) return false;
      if ('failure' in result) {
        if (isStop(result.failure)) {
          setStop(result.failure);
          return null;
        }
        setLoadFailed(true);
        return false;
      }
      setLoadFailed(false);
      const { messages: fresh, latestCursor, nextCursor } = result.data;
      if (latestCursor) cursor.current = latestCursor;
      if (fresh.length) {
        added = true;
        fresh.forEach((m) => touch(Date.parse(m.createdAt)));
        if (fresh.some((m) => m.author === 'human')) setWaitsForPerson(false);
        setMessages((old) => {
          const known = new Set(old.map((m) => m.id));
          const news = fresh.filter((m) => !known.has(m.id));
          return news.length ? [...old, ...news] : old;
        });
      }
      if (!nextCursor) break;
    }
    return added;
  }, [channelKey]);

  useEffect(() => {
    current.current = sessionId;
    if (!sessionId || stop) return;
    let timer: number | undefined;
    let done = false;
    let idle = 0;
    const schedule = () => {
      window.clearTimeout(timer);
      const delay = nextPollDelay({
        open,
        hidden: document.visibilityState === 'hidden',
        idle,
        sinceActivityMs: activity.current === null ? null : Date.now() - activity.current,
      });
      if (delay !== null && !done) timer = window.setTimeout(tick, delay);
    };
    const tick = async () => {
      // One read at a time: two would ask for the same page.
      reading.current ??= read().finally(() => {
        reading.current = null;
      });
      const added = await reading.current;
      if (done || added === null) return;
      idle = added ? 0 : idle + 1;
      schedule();
    };
    const visibility = () => (document.visibilityState === 'hidden' ? schedule() : void tick());
    document.addEventListener('visibilitychange', visibility);
    void tick();
    return () => {
      done = true;
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', visibility);
    };
  }, [sessionId, open, stop, wake, read]);

  const patch = (id: string, change: Partial<Pending>) =>
    setPending((all) => all.map((p) => (p.id === id ? { ...p, ...change } : p)));

  const deliver = async (item: Pick<Pending, 'id' | 'text' | 'session' | 'name'>) => {
    const { session } = item;
    current.current = session;
    const result = await sendMessage(channelKey, session, item.name, item.text, item.id);
    if (current.current !== session) return;
    if ('data' in result) {
      touch(Date.now());
      setWaitsForPerson(result.data.humanInTheLoop);
      patch(item.id, { state: 'sent', serverId: result.data.messageId });
      setWake((n) => n + 1);
    } else if (result.failure === 'name') {
      setPending((all) => all.filter((p) => p.id !== item.id));
      onNameRefused(item.text);
    } else {
      if (isStop(result.failure)) setStop(result.failure);
      patch(item.id, { state: 'failed', failure: result.failure, retryAfter: result.retryAfter });
    }
  };

  // A message whose answer is not here can already be in the history that was read: one of the
  // visitor's own, with the same words, that arrived after it was sent and no other send claims.
  const claimed = new Set(pending.map((p) => p.serverId));
  const inHistory = new Set<string>();
  for (const p of pending) {
    // Still unconfirmed after asking again: it stays in sight with its «Reintentar».
    if (p.serverId || (p.state === 'failed' && (p.settled || p.failure !== 'network'))) continue;
    const found = messages
      .slice(p.after)
      .find((m) => m.author === 'client' && m.content === p.text && !claimed.has(m.id));
    if (!found) continue;
    claimed.add(found.id);
    inHistory.add(p.id);
  }

  // The same Idempotency-Key answers which message it was, without storing it twice.
  useEffect(() => {
    for (const p of pending) {
      if (p.state !== 'failed' || !inHistory.has(p.id)) continue;
      queueMicrotask(() => {
        patch(p.id, { state: 'sending', failure: undefined, settled: true });
        void deliver(p);
      });
    }
  });

  return {
    messages,
    /** Sent from here and not in the history yet. */
    pending: pending.filter((p) => !inHistory.has(p.id) && !messages.some((m) => m.id === p.serverId)),
    stop,
    loadFailed,
    waitsForPerson,
    reload: () => setWake((n) => n + 1),
    send(session: string, name: string, text: string) {
      const item: Pending = {
        id: randomId(),
        text,
        at: new Date().toISOString(),
        state: 'sending',
        session,
        name,
        after: messages.length,
      };
      setPending((all) => [...all, item]);
      void deliver(item);
    },
    retry(item: Pending) {
      patch(item.id, { state: 'sending', failure: undefined });
      void deliver(item);
    },
    reset() {
      cursor.current = null;
      activity.current = null;
      current.current = null;
      setMessages([]);
      setPending([]);
      setStop(null);
      setLoadFailed(false);
      setWaitsForPerson(false);
    },
  };
}
