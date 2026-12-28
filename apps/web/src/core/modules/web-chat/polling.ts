const SECOND = 1000;
/** How long a closed panel keeps looking for an answer after the last message. */
const WAITING = 10 * 60 * SECOND;

export interface PollState {
  /** Whether the panel is open. */
  open: boolean;
  /** Whether the browser tab is out of sight. */
  hidden: boolean;
  /** Reads in a row that brought nothing. */
  idle: number;
  /** Since the last message either way; `null` when there is none. */
  sinceActivityMs: number | null;
}

/** Milliseconds until the next read, or `null` to stop. */
export function nextPollDelay({ open, hidden, idle, sinceActivityMs }: PollState): number | null {
  if (!open) {
    if (sinceActivityMs === null || sinceActivityMs > WAITING) return null;
    return (hidden ? 60 : 20) * SECOND;
  }
  if (hidden) return 30 * SECOND;
  return Math.min(3 * SECOND * 1.5 ** idle, 15 * SECOND);
}
