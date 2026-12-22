'use client';

import { useCallback, useRef, type KeyboardEvent } from 'react';

/**
 * Keyboard of a button that opens a `role="menu"` (WAI menu button): the first item gets the focus,
 * arrows and Home/End walk the items, Escape returns to the button and Tab leaves.
 *
 * Give `triggerRef` and `onTriggerKeyDown` to the button, `menuRef` and `onMenuKeyDown` to the menu.
 */
export function useMenuKeyboard(open: boolean, setOpen: (open: boolean) => void) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuNode = useRef<HTMLElement | null>(null);
  const fromEnd = useRef(false);

  const items = () =>
    Array.from(menuNode.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []);
  const focus = (item: HTMLElement | undefined) => item?.focus({ preventScroll: true });

  // Runs when the menu is mounted, which may be after `open` (a positioned portal).
  const menuRef = useCallback((node: HTMLElement | null) => {
    menuNode.current = node;
    if (!node) return;
    const list = items();
    // The menu is one Tab stop: only the arrows move inside it.
    list.forEach((item) => (item.tabIndex = -1));
    focus(fromEnd.current ? list.at(-1) : list[0]);
    fromEnd.current = false;
  }, []);

  const onTriggerKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    const up = event.key === 'ArrowUp';
    if (open) focus(up ? items().at(-1) : items()[0]);
    else {
      fromEnd.current = up;
      setOpen(true);
    }
  };

  /** Call before acting on a chosen item, so whatever opens returns the focus to the button. */
  const returnFocus = () => triggerRef.current?.focus();

  const onMenuKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape' || event.key === 'Tab') {
      // Tab is not prevented: the browser carries on from the button.
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
      }
      returnFocus();
      setOpen(false);
      return;
    }
    const list = items();
    const at = list.indexOf(document.activeElement as HTMLElement);
    const next = {
      ArrowDown: (at + 1) % list.length,
      ArrowUp: at <= 0 ? list.length - 1 : at - 1,
      Home: 0,
      End: list.length - 1,
    }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    focus(list[next]);
  };

  return { triggerRef, menuRef, onTriggerKeyDown, onMenuKeyDown, returnFocus };
}
