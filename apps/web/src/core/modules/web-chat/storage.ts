/** What the frame remembers of a visitor, per channel: no more than this. */
export interface Visitor {
  sessionId: string;
  name: string;
  /** The last message seen with the panel open. */
  seenId: string | null;
}

function parse(raw: string | null): Visitor | null {
  try {
    const v = JSON.parse(raw ?? 'null') as Partial<Visitor> | null;
    if (typeof v?.sessionId !== 'string' || typeof v.name !== 'string') return null;
    return { sessionId: v.sessionId, name: v.name, seenId: typeof v.seenId === 'string' ? v.seenId : null };
  } catch {
    return null;
  }
}

/** The frame's own storage; memory when the browser blocks it (the chat then lasts until reload). */
export function openVisitorStore(channelKey: string) {
  const name = `vg-chat:${channelKey}`;
  let memory: Visitor | null = null;
  let blocked = false;
  return {
    key: name,
    /** What any tab of this browser stored last. */
    read(): Visitor | null {
      try {
        return blocked ? memory : parse(window.localStorage.getItem(name));
      } catch {
        return memory;
      }
    },
    write(visitor: Visitor): void {
      memory = visitor;
      try {
        window.localStorage.setItem(name, JSON.stringify(visitor));
      } catch {
        blocked = true;
      }
    },
    forget(): void {
      memory = null;
      try {
        window.localStorage.removeItem(name);
      } catch {
        // Blocked: there was nothing stored.
      }
    },
  };
}

/** A random UUID (v4), also where `crypto.randomUUID` needs a secure context. */
export function randomId(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
