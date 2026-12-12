'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { VantiosEvent, VantiosRunContext, VantiosThreadDetailDto } from '@vantegrate/api-types';
import type { ChatMessage, RunFailure, StepStatus, ToolStep } from './chatTypes';
import { RunHttpError, resumeRun, startRun, type RunCursor } from './runStream';

const THREAD_KEY = 'vantios-thread';

const NETWORK_FAILURE: RunFailure = {
  code: 'NETWORK',
  message: 'Se cortó la conexión. Lo que ya llegó quedó guardado.',
  retryable: true,
};

function assistantMessage(id: string): ChatMessage {
  return {
    id,
    role: 'assistant',
    content: '',
    steps: [],
    streaming: true,
    stopped: false,
    error: null,
    confirm: null,
  };
}

function isAbort(err: unknown): boolean {
  return err instanceof DOMException && err.name === 'AbortError';
}

export function messagesFromThread(detail: VantiosThreadDetailDto): ChatMessage[] {
  return detail.messages
    .filter((m) => (m.role as string) === 'user' || (m.role as string) === 'assistant')
    .map((m) => ({
      id: m.id,
      role: m.role as string as 'user' | 'assistant',
      content: m.content,
      steps: (m.toolTrace ?? []).map(
        (t): ToolStep => ({
          callId: t.callId,
          tool: t.tool,
          label: t.label,
          status: (t.status as string) === 'error' ? 'error' : 'ok',
          durationMs: t.durationMs,
          summary: t.summary,
        }),
      ),
      streaming: false,
      stopped: false,
      error: null,
      confirm: null,
    }));
}

/**
 * State and I/O of the chat. Message objects are immutable and only the active one is replaced
 * while a run streams, so memoized rows of the history keep their identity. Text deltas are
 * accumulated in a ref and committed once per animation frame.
 */
export function useVantiosChat(getContext: () => VantiosRunContext | null) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [busy, setBusy] = useState(false);
  const [threadId, setThreadId] = useState<string | null>(null);
  const threadRef = useRef<string | null>(null);
  const busyRef = useRef(false);
  const counter = useRef(0);
  const controllerRef = useRef<AbortController | null>(null);
  const cursorsRef = useRef(new Map<string, RunCursor>());
  const pendingRef = useRef<{ aid: string; text: string } | null>(null);
  const frameRef = useRef<number | null>(null);
  const contextRef = useRef(getContext);
  useEffect(() => {
    contextRef.current = getContext;
  });

  const patch = useCallback((aid: string, fn: (m: ChatMessage) => ChatMessage) => {
    setMessages((prev) => prev.map((m) => (m.id === aid ? fn(m) : m)));
  }, []);

  const flush = useCallback(() => {
    if (frameRef.current !== null) {
      cancelAnimationFrame(frameRef.current);
      frameRef.current = null;
    }
    const pending = pendingRef.current;
    if (!pending || !pending.text) return;
    const { aid, text } = pending;
    pending.text = '';
    setMessages((prev) => prev.map((m) => (m.id === aid ? { ...m, content: m.content + text } : m)));
  }, []);

  const scheduleFlush = useCallback(() => {
    if (frameRef.current !== null) return;
    frameRef.current = requestAnimationFrame(() => {
      frameRef.current = null;
      flush();
    });
  }, [flush]);

  const applyEvent = useCallback(
    (aid: string, event: VantiosEvent) => {
      switch (event.event) {
        case 'TEXT_MESSAGE_DELTA': {
          const pending = pendingRef.current;
          if (pending && pending.aid === aid) pending.text += event.data.delta;
          else pendingRef.current = { aid, text: event.data.delta };
          scheduleFlush();
          return;
        }
        case 'TOOL_CALL_START': {
          flush();
          const d = event.data;
          patch(aid, (m) => ({
            ...m,
            steps: [...m.steps, { callId: d.call_id, tool: d.tool, label: d.label, status: 'running' }],
          }));
          return;
        }
        case 'TOOL_CALL_RESULT': {
          flush();
          const d = event.data;
          const status: StepStatus = (d.status as string) === 'error' ? 'error' : 'ok';
          patch(aid, (m) => ({
            ...m,
            steps: m.steps.map((s) =>
              s.callId === d.call_id
                ? { ...s, status, durationMs: d.duration_ms, summary: d.summary }
                : s,
            ),
          }));
          return;
        }
        case 'ACTION_CONFIRM_REQUIRED': {
          flush();
          const d = event.data;
          patch(aid, (m) => ({
            ...m,
            confirm: {
              actionId: d.pending_action_id,
              tool: d.tool,
              title: d.title,
              summary: d.summary,
              state: { kind: 'pending' },
            },
          }));
          return;
        }
        case 'RUN_FINISHED':
          flush();
          patch(aid, (m) => ({ ...m, streaming: false }));
          return;
        case 'RUN_ERROR': {
          flush();
          const d = event.data;
          patch(aid, (m) => ({
            ...m,
            streaming: false,
            error: { code: d.code, message: d.message, retryable: d.retryable },
          }));
          return;
        }
      }
    },
    [flush, patch, scheduleFlush],
  );

  const settle = useCallback(
    (aid: string, err: unknown) => {
      flush();
      if (isAbort(err) || controllerRef.current?.signal.aborted) {
        patch(aid, (m) => ({
          ...m,
          streaming: false,
          stopped: true,
          steps: m.steps.map((s) => (s.status === 'running' ? { ...s, status: 'stopped' } : s)),
        }));
        return;
      }
      const error: RunFailure =
        err instanceof RunHttpError
          ? { code: String(err.status), message: err.message, retryable: false }
          : NETWORK_FAILURE;
      patch(aid, (m) => ({ ...m, streaming: false, error }));
    },
    [flush, patch],
  );

  const drive = useCallback(
    async (aid: string, run: (signal: AbortSignal) => Promise<void>) => {
      const controller = new AbortController();
      controllerRef.current = controller;
      busyRef.current = true;
      setBusy(true);
      try {
        await run(controller.signal);
        flush();
        patch(aid, (m) => (m.streaming ? { ...m, streaming: false } : m));
      } catch (err) {
        settle(aid, err);
      } finally {
        if (controllerRef.current === controller) controllerRef.current = null;
        busyRef.current = false;
        setBusy(false);
      }
    },
    [flush, patch, settle],
  );

  const ensureThread = useCallback(async (): Promise<string> => {
    if (threadRef.current) return threadRef.current;
    const res = await fetch('/api/ai/threads', { method: 'POST' });
    if (!res.ok) throw new RunHttpError(res.status, 'No se pudo abrir el chat.');
    const body = (await res.json()) as { id: string };
    threadRef.current = body.id;
    setThreadId(body.id);
    try {
      window.sessionStorage.setItem(THREAD_KEY, body.id);
    } catch {
      // Session storage may be unavailable; the thread then lasts until the panel is reloaded.
    }
    return body.id;
  }, []);

  const send = useCallback(
    (text: string) => {
      const clean = text.trim();
      if (!clean || busyRef.current) return;
      counter.current += 1;
      const n = counter.current;
      const aid = `a-${n}`;
      const user: ChatMessage = {
        id: `u-${n}`,
        role: 'user',
        content: clean,
        steps: [],
        streaming: false,
        stopped: false,
        error: null,
        confirm: null,
      };
      setMessages((prev) => [...prev, user, assistantMessage(aid)]);
      void drive(aid, async (signal) => {
        const id = await ensureThread();
        const cursor: RunCursor = { threadId: id, runId: null, lastEventId: '' };
        cursorsRef.current.set(aid, cursor);
        await startRun({
          cursor,
          signal,
          text: clean,
          context: contextRef.current(),
          onEvent: (event) => applyEvent(aid, event),
        });
      });
    },
    [applyEvent, drive, ensureThread],
  );

  const stop = useCallback(() => {
    controllerRef.current?.abort();
  }, []);

  const resume = useCallback(
    (aid: string) => {
      const cursor = cursorsRef.current.get(aid);
      if (!cursor || busyRef.current) return;
      patch(aid, (m) => ({ ...m, error: null, streaming: true }));
      void drive(aid, (signal) =>
        resumeRun({ cursor, signal, onEvent: (event) => applyEvent(aid, event) }),
      );
    },
    [applyEvent, drive, patch],
  );

  const decide = useCallback(
    async (aid: string, actionId: string, decision: 'confirm' | 'reject') => {
      const set = (state: NonNullable<ChatMessage['confirm']>['state']) =>
        patch(aid, (m) => (m.confirm ? { ...m, confirm: { ...m.confirm, state } } : m));
      set({ kind: 'working' });
      try {
        const res = await fetch(`/api/ai/actions/${encodeURIComponent(actionId)}/${decision}`, {
          method: 'POST',
        });
        if (res.ok) {
          set(
            decision === 'confirm'
              ? { kind: 'confirmed', at: new Date().toISOString() }
              : { kind: 'rejected' },
          );
        } else if (res.status === 404) {
          set({ kind: 'gone', message: 'Esta acción ya no está disponible.' });
        } else if (res.status === 409) {
          set({ kind: 'gone', message: 'Esta acción ya se resolvió o venció.' });
        } else {
          set({ kind: 'failed', message: 'No se pudo completar la acción. Probá de nuevo.' });
        }
      } catch {
        set({ kind: 'failed', message: 'No se pudo completar la acción. Probá de nuevo.' });
      }
    },
    [patch],
  );

  const newConversation = useCallback(() => {
    if (busyRef.current) return;
    threadRef.current = null;
    setThreadId(null);
    cursorsRef.current.clear();
    try {
      window.sessionStorage.removeItem(THREAD_KEY);
    } catch {
      // See ensureThread.
    }
    setMessages([]);
  }, []);

  const loadThread = useCallback(async (id: string): Promise<boolean> => {
    if (busyRef.current) return false;
    try {
      const res = await fetch(`/api/ai/threads/${encodeURIComponent(id)}`);
      if (!res.ok) return false;
      const detail = (await res.json()) as VantiosThreadDetailDto;
      threadRef.current = id;
      setThreadId(id);
      cursorsRef.current.clear();
      try {
        window.sessionStorage.setItem(THREAD_KEY, id);
      } catch {
        // See ensureThread.
      }
      setMessages(messagesFromThread(detail));
      return true;
    } catch {
      return false;
    }
  }, []);

  // Restore the session thread once.
  useEffect(() => {
    let saved: string | null = null;
    try {
      saved = window.sessionStorage.getItem(THREAD_KEY);
    } catch {
      saved = null;
    }
    if (!saved) return;
    void (async () => {
      await loadThread(saved);
    })();
  }, [loadThread]);

  useEffect(
    () => () => {
      controllerRef.current?.abort();
      if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);
    },
    [],
  );

  return { messages, busy, threadId, send, stop, resume, decide, newConversation, loadThread };
}
