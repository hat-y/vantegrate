import type { VantiosEvent, VantiosRunContext } from '@vantegrate/api-types';
import { SafeError, errorText, parseProblem } from '@/core/lib/errors/userError';
import { SseParser, isTerminal, toVantiosEvent } from './sse';

/** Where a run stands, so a dropped connection can resume after the last event seen. */
export interface RunCursor {
  threadId: string;
  runId: string | null;
  lastEventId: string;
}

export class RunHttpError extends SafeError {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'RunHttpError';
  }
}

/** The stream ended (or broke) before RUN_FINISHED / RUN_ERROR and could not be resumed. */
export class StreamDropped extends Error {
  constructor() {
    super('stream dropped');
    this.name = 'StreamDropped';
  }
}

export interface RunOptions {
  cursor: RunCursor;
  signal: AbortSignal;
  onEvent: (event: VantiosEvent) => void;
}

const TURN_FAILED = 'El turno no se pudo completar.';

async function problemMessage(res: Response): Promise<string> {
  const body = parseProblem(await res.text().catch(() => ''));
  return errorText({ status: res.status, code: body?.code, detail: body?.detail, fallback: TURN_FAILED });
}

/** Reads the body to its end. Returns whether a terminal event was seen. Network errors throw. */
async function pump(res: Response, { cursor, onEvent }: RunOptions): Promise<boolean> {
  if (!res.body) return false;
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  const parser = new SseParser();
  let terminal = false;
  const dispatch = (text: string) => {
    for (const record of parser.feed(text)) {
      if (record.id) cursor.lastEventId = record.id;
      const event = toVantiosEvent(record);
      if (!event) continue;
      if (isTerminal(event)) terminal = true;
      onEvent(event);
    }
  };
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    dispatch(decoder.decode(value, { stream: true }));
  }
  dispatch(decoder.decode());
  return terminal;
}

/** `GET /threads/:id/runs/:run_id` with `Last-Event-ID`: the events after the last one seen. */
export async function resumeRun(opts: RunOptions): Promise<void> {
  const { cursor, signal } = opts;
  if (!cursor.runId) throw new StreamDropped();
  const res = await fetch(`/api/ai/threads/${cursor.threadId}/runs/${cursor.runId}`, {
    headers: { 'Last-Event-ID': cursor.lastEventId || '0' },
    signal,
  });
  if (!res.ok) throw new RunHttpError(res.status, await problemMessage(res));
  if (!(await pump(res, opts))) throw new StreamDropped();
}

/**
 * Starts a turn and streams it. If the connection drops before a terminal event it resumes once
 * with `Last-Event-ID`; a second drop throws `StreamDropped` (the UI offers "Retomar").
 */
export async function startRun(
  opts: RunOptions & {
    text: string;
    context: VantiosRunContext | null;
    /** Ids of the files uploaded for this message. */
    attachmentIds?: string[];
    /** Set when `text` is the transcript of a voice note of this many seconds. */
    voiceSeconds?: number;
  },
): Promise<void> {
  const { cursor, signal, text, context, attachmentIds, voiceSeconds } = opts;
  const res = await fetch(`/api/ai/threads/${cursor.threadId}/runs`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
    body: JSON.stringify({
      text,
      context,
      ...(attachmentIds && attachmentIds.length > 0 ? { attachmentIds } : {}),
      ...(voiceSeconds ? { voiceSeconds } : {}),
    }),
    signal,
  });
  if (!res.ok) throw new RunHttpError(res.status, await problemMessage(res));
  cursor.runId = res.headers.get('x-run-id');
  try {
    if (await pump(res, opts)) return;
  } catch (err) {
    if (signal.aborted) throw err;
  }
  if (signal.aborted) throw new DOMException('The operation was aborted.', 'AbortError');
  await resumeRun(opts);
}
