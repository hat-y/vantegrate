import type { VantiosEvent } from '@vantegrate/api-types';

/** One dispatched SSE record: the `id:` in force, the `event:` name and the joined `data:` lines. */
export interface SseRecord {
  id: string;
  event: string;
  data: string;
}

export function isApplePlatform(platform?: string): boolean {
  const value =
    platform ?? (typeof navigator !== 'undefined' ? `${navigator.platform} ${navigator.userAgent}` : '');
  return /Mac|iPhone|iPad|iPod/i.test(value);
}

export function vantiosShortcutLabel(platform?: string): '⌘J' | 'Ctrl+J' {
  return isApplePlatform(platform) ? '⌘J' : 'Ctrl+J';
}

export function searchShortcutLabel(platform?: string): '⌘K' | 'Ctrl+K' {
  return isApplePlatform(platform) ? '⌘K' : 'Ctrl+K';
}

export function isVantiosShortcut(event: {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}): boolean {
  return (
    (event.metaKey || event.ctrlKey) &&
    !event.altKey &&
    !event.shiftKey &&
    event.key.toLowerCase() === 'j'
  );
}

/**
 * Incremental SSE parser (WHATWG "event stream" rules). Feed it decoded text as it arrives; a
 * record is returned only once its blank line has been seen, so an event split across chunks —
 * even in the middle of a line or of a CRLF — comes out whole.
 */
export class SseParser {
  private buffer = '';
  private lastId = '';
  private event = '';
  private data: string[] = [];

  feed(chunk: string): SseRecord[] {
    this.buffer += chunk;
    const out: SseRecord[] = [];
    let start = 0;
    for (let i = 0; i < this.buffer.length; i++) {
      const ch = this.buffer[i];
      if (ch !== '\n' && ch !== '\r') continue;
      // A trailing CR may be the first half of a CRLF: wait for the next chunk.
      if (ch === '\r' && i === this.buffer.length - 1) break;
      const line = this.buffer.slice(start, i);
      if (ch === '\r' && this.buffer[i + 1] === '\n') i++;
      start = i + 1;
      const record = this.line(line);
      if (record) out.push(record);
    }
    this.buffer = this.buffer.slice(start);
    return out;
  }

  private line(line: string): SseRecord | null {
    if (line === '') {
      const record =
        this.data.length > 0 || this.event
          ? { id: this.lastId, event: this.event, data: this.data.join('\n') }
          : null;
      this.event = '';
      this.data = [];
      return record;
    }
    if (line.startsWith(':')) return null;
    const colon = line.indexOf(':');
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? '' : line.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'id') this.lastId = value;
    else if (field === 'event') this.event = value;
    else if (field === 'data') this.data.push(value);
    return null;
  }
}

const NAMES: ReadonlySet<string> = new Set<VantiosEvent['event']>([
  'TOOL_CALL_START',
  'TOOL_CALL_RESULT',
  'TEXT_MESSAGE_DELTA',
  'ACTION_CONFIRM_REQUIRED',
  'VISUAL_REPORT',
  'RUN_FINISHED',
  'RUN_ERROR',
]);

/** The typed event of a record, or `null` for an unknown name or a payload that is not JSON. */
export function toVantiosEvent(record: SseRecord): VantiosEvent | null {
  if (!NAMES.has(record.event)) return null;
  try {
    return { event: record.event, data: JSON.parse(record.data) } as VantiosEvent;
  } catch {
    return null;
  }
}

export function isTerminal(event: VantiosEvent): boolean {
  return event.event === 'RUN_FINISHED' || event.event === 'RUN_ERROR';
}
