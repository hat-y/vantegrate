/**
 * Reply window of a WhatsApp conversation (24 h from the last message of the
 * contact). Pure rules, the sentence of the strip and a one-minute clock.
 * Salesforce draws the countdown only (replyWindow.js); here the same view also
 * locks the composer, which the backend would refuse anyway.
 */

import { useEffect, useState } from 'react';
import type { ChatReplyWindowDto } from '@vantegrate/api-types';

export const REPLY_WINDOW_TICK_MS = 60_000;
/** Under this much time left the strip turns into a warning. */
export const REPLY_WINDOW_WARN_MS = 60 * 60 * 1000;

export const REPLY_WINDOW_CLOSED_COPY =
  'La ventana de respuesta se cerró. El contacto tiene que escribir primero.';

export interface ReplyWindowView {
  open: boolean;
  /** "Podés responder durante HH:MM", or the closed message. */
  text: string;
  /** Open with less than an hour left. */
  urgent: boolean;
}

const two = (n: number) => String(n).padStart(2, '0');

/** `null` when the channel has no window. */
export function replyWindowView(
  window: ChatReplyWindowDto | null | undefined,
  nowMs: number,
): ReplyWindowView | null {
  if (!window) return null;
  const closesAt = window.closesAt ? Date.parse(window.closesAt) : Number.NaN;
  const remaining = closesAt - nowMs;
  if (!Number.isFinite(remaining) || remaining <= 0) {
    return { open: false, text: REPLY_WINDOW_CLOSED_COPY, urgent: true };
  }
  const totalMinutes = Math.floor(remaining / 60_000);
  return {
    open: true,
    text: `Podés responder durante ${two(Math.floor(totalMinutes / 60))}:${two(totalMinutes % 60)}`,
    urgent: remaining < REPLY_WINDOW_WARN_MS,
  };
}

/** The current instant, refreshed every minute while `active`. */
export function useMinuteClock(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const id = setInterval(() => setNow(Date.now()), REPLY_WINDOW_TICK_MS);
    return () => clearInterval(id);
  }, [active]);
  return now;
}
