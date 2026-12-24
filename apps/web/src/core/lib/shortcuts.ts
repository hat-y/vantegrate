'use client';

import { useSyncExternalStore } from 'react';

/** The keys of the device in use; `none` for a phone or tablet, where no shortcut is written. */
export type Keyboard = 'apple' | 'other' | 'none';

const TOUCH_ONLY = '(hover: none) and (pointer: coarse)';

const touchOnly = () => typeof window.matchMedia === 'function' && window.matchMedia(TOUCH_ONLY).matches;

function readKeyboard(): Keyboard {
  if (touchOnly()) return 'none';
  return /Mac|iPhone|iPad|iPod/i.test(`${navigator.platform} ${navigator.userAgent}`) ? 'apple' : 'other';
}

function subscribe(onChange: () => void): () => void {
  if (typeof window.matchMedia !== 'function') return () => {};
  const list = window.matchMedia(TOUCH_ONLY);
  list.addEventListener?.('change', onChange);
  return () => list.removeEventListener?.('change', onChange);
}

/** `none` until the page knows its device, so the keys of another system are never shown. */
export function useKeyboard(): Keyboard {
  return useSyncExternalStore(subscribe, readKeyboard, () => 'none');
}

/** «⌘K» on a Mac, «Ctrl+K» elsewhere, empty without a keyboard. */
export function withMod(keyboard: Keyboard, key: string): string {
  if (keyboard === 'none') return '';
  if (keyboard === 'other') return `Ctrl+${key}`;
  return key.length > 1 ? `⌘ ${key}` : `⌘${key}`;
}
