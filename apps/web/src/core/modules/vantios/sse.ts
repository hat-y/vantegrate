export interface SseRecord {
  id: string;
  event: string;
  data: unknown;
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

/** Splits an SSE body into records. A reconnect sends only the events after Last-Event-ID. */
export function parseSse(body: string): SseRecord[] {
  const out: SseRecord[] = [];
  for (const block of body.split('\n\n')) {
    if (!block.trim()) continue;
    let id = '';
    let event = '';
    const dataLines: string[] = [];
    for (const line of block.split('\n')) {
      if (line.startsWith('id: ')) id = line.slice(4);
      else if (line.startsWith('event: ')) event = line.slice(7);
      else if (line.startsWith('data: ')) dataLines.push(line.slice(6));
    }
    if (!event) continue;
    let data: unknown = null;
    const raw = dataLines.join('\n');
    if (raw) {
      try {
        data = JSON.parse(raw) as unknown;
      } catch {
        data = raw;
      }
    }
    out.push({ id, event, data });
  }
  return out;
}
