'use client';

import { useEffect } from 'react';

/** Inputs the person picks or presses instead of writing in. */
const NOT_WRITING = new Set([
  'button',
  'checkbox',
  'color',
  'file',
  'image',
  'radio',
  'range',
  'reset',
  'submit',
]);

function isWriting(target: EventTarget | null): boolean {
  if (target instanceof HTMLInputElement) return !target.readOnly && !NOT_WRITING.has(target.type);
  if (target instanceof HTMLTextAreaElement) return !target.readOnly;
  return (
    target instanceof HTMLElement &&
    target.closest('[contenteditable]:not([contenteditable="false"])') !== null
  );
}

function isShown(el: HTMLElement): boolean {
  return el.closest('[hidden], [inert]') === null && (el.checkVisibility?.() ?? true);
}

function firstShown(selector: string): HTMLElement | undefined {
  return Array.from(document.querySelectorAll<HTMLElement>(selector)).find(isShown);
}

/**
 * «/» for the whole app. A screen marks its list search with `data-search="list"` and a section
 * search with `data-search="section"`; the list wins, and with neither `openGeneral` runs.
 */
export function useSearchKey(openGeneral: () => void): void {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      // AltGr reports Ctrl+Alt on some layouts and is how they write «/».
      const combined =
        (event.metaKey || event.ctrlKey || event.altKey) && !event.getModifierState('AltGraph');
      if (event.key !== '/' || combined || event.defaultPrevented || isWriting(event.target)) return;
      // Behind an open dialog there is nothing to move to.
      if (firstShown('[role="dialog"][aria-modal="true"]')) return;
      event.preventDefault();
      const search =
        firstShown('input[data-search="list"]:not(:disabled)') ??
        firstShown('input[data-search="section"]:not(:disabled)');
      if (!search) {
        openGeneral();
        return;
      }
      search.focus();
      (search as HTMLInputElement).select();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [openGeneral]);
}
