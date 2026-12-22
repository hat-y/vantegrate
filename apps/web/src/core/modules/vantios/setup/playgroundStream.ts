import type {
  VantiosEvent,
  VantiosPlaygroundRequest,
  VantiosPromptReportDto,
} from '@vantegrate/api-types';
import type { ChatMessage, StepStatus } from '../chatTypes';
import { SseParser, isTerminal, toVantiosEvent } from '../sse';
import { parseError } from './adminClient';
import { SafeError } from '@/core/lib/errors/userError';

export class PlaygroundDropped extends SafeError {
  constructor() {
    super('La conexión se cortó antes de terminar la respuesta.');
    this.name = 'PlaygroundDropped';
  }
}

/**
 * `POST /api/setup/vantios/playground`: streams the answer of "Probar el borrador". The first
 * event is `PROMPT_REPORT` (the layers), the rest are the same events as a chat run.
 */
export async function runPlayground(
  body: VantiosPlaygroundRequest,
  opts: {
    signal: AbortSignal;
    onReport: (report: VantiosPromptReportDto) => void;
    onEvent: (event: VantiosEvent) => void;
  },
): Promise<void> {
  const res = await fetch('/api/setup/vantios/playground', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
    body: JSON.stringify(body),
    signal: opts.signal,
  });
  if (!res.ok) throw await parseError(res);
  if (!res.body) throw new PlaygroundDropped();
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  const parser = new SseParser();
  let terminal = false;
  const dispatch = (text: string) => {
    for (const record of parser.feed(text)) {
      if (record.event === 'PROMPT_REPORT') {
        try {
          opts.onReport(JSON.parse(record.data) as VantiosPromptReportDto);
        } catch {
          // A report that is not JSON is skipped; the answer itself still streams.
        }
        continue;
      }
      const event = toVantiosEvent(record);
      if (!event) continue;
      if (isTerminal(event)) terminal = true;
      opts.onEvent(event);
    }
  };
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    dispatch(decoder.decode(value, { stream: true }));
  }
  dispatch(decoder.decode());
  if (!terminal) throw new PlaygroundDropped();
}

export function emptyAnswer(): ChatMessage {
  return {
    id: 'playground-answer',
    role: 'assistant',
    content: '',
    steps: [],
    streaming: true,
    stopped: false,
    error: null,
    confirm: null,
  };
}

/** Folds one event into the message the chat's `MessageRow` renders (text, steps, errors). */
export function applyPlaygroundEvent(m: ChatMessage, event: VantiosEvent): ChatMessage {
  switch (event.event) {
    case 'TEXT_MESSAGE_DELTA':
      return { ...m, content: m.content + event.data.delta };
    case 'TOOL_CALL_START':
      return {
        ...m,
        steps: [
          ...m.steps,
          { callId: event.data.call_id, tool: event.data.tool, label: event.data.label, status: 'running' },
        ],
      };
    case 'TOOL_CALL_RESULT': {
      const status: StepStatus = (event.data.status as string) === 'error' ? 'error' : 'ok';
      return {
        ...m,
        steps: m.steps.map((s) =>
          s.callId === event.data.call_id
            ? { ...s, status, durationMs: event.data.duration_ms, summary: event.data.summary }
            : s,
        ),
      };
    }
    case 'RUN_FINISHED':
      return { ...m, streaming: false };
    case 'RUN_ERROR':
      return {
        ...m,
        streaming: false,
        error: { code: event.data.code, message: event.data.message, retryable: false },
      };
    default:
      return m;
  }
}
