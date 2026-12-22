'use client';

import React, { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import { flushSync } from 'react-dom';

const THRESHOLD_PX = 5;
const SLIDE_MS = 180;
const EDGE_PX = 48;
const SCROLL_STEP_PX = 8;
const SLIDE = `transform ${SLIDE_MS}ms ease-out`;

const reducedMotion = (): boolean =>
  window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;

const slotsOf = (list: HTMLElement): HTMLElement[] =>
  Array.from(list.querySelectorAll<HTMLElement>(':scope > [data-tab-slot]'));

/** Applies `change` and slides every tab from where it was seen to where it ends up. */
export function glide(list: HTMLElement, change: () => void, lifted?: HTMLElement): void {
  const seen = new Map(slotsOf(list).map((el) => [el, el.getBoundingClientRect().left]));
  for (const el of seen.keys()) {
    el.style.transition = '';
    el.style.transform = '';
  }
  change();
  const moving: HTMLElement[] = [];
  if (!reducedMotion()) {
    for (const [el, left] of seen) {
      const offset = left - el.getBoundingClientRect().left;
      if (!offset) continue;
      el.style.transform = `translateX(${offset}px)`;
      moving.push(el);
    }
  }
  if (moving.length > 0) void list.offsetWidth;
  for (const el of moving) {
    el.style.transition = SLIDE;
    el.style.transform = '';
  }
  const settle = () => {
    for (const el of moving) if (el.style.transform === '') el.style.transition = '';
    if (lifted && !lifted.hasAttribute('data-held')) lifted.removeAttribute('data-dragging');
  };
  if (moving.length > 0) window.setTimeout(settle, SLIDE_MS);
  else settle();
}

function swallowClick(): void {
  const stop = (e: Event) => {
    e.preventDefault();
    e.stopPropagation();
  };
  window.addEventListener('click', stop, true);
  window.setTimeout(() => window.removeEventListener('click', stop, true), 0);
}

/**
 * Pointer drag of a tab inside its own group (pinned or not). The movement is written straight to
 * the DOM; React only hears about it once, when the tab is released in a new position.
 */
export function useTabDrag(
  listRef: React.RefObject<HTMLDivElement | null>,
  tabs: ReadonlyArray<{ id: string }>,
  onMove: ((id: string, toIndex: number) => void) | undefined,
): (e: React.PointerEvent<HTMLElement>) => void {
  const abortRef = useRef<(() => void) | null>(null);
  const onMoveRef = useRef(onMove);
  useLayoutEffect(() => {
    onMoveRef.current = onMove;
  }, [onMove]);

  // A tab opened, closed or moved elsewhere cancels the drag: its measurements are stale.
  const order = tabs.map((t) => t.id).join(' ');
  useLayoutEffect(() => () => abortRef.current?.(), [order]);
  useEffect(() => () => abortRef.current?.(), []);

  return useCallback(
    (down: React.PointerEvent<HTMLElement>) => {
      const list = listRef.current;
      const slot = down.currentTarget;
      if (!list || down.button !== 0 || down.pointerType === 'touch') return;
      if ((down.target as Element).closest('[data-tab-control]')) return;
      abortRef.current?.();

      const startX = down.clientX;
      let pointerX = startX;
      let drag: {
        group: { el: HTMLElement; left: number; width: number }[];
        from: number;
        to: number;
        step: number;
        startScroll: number;
      } | null = null;
      let cancelled = false;
      let frame = 0;

      const follow = () => {
        if (!drag) return;
        const { group, from, step } = drag;
        const own = group[from];
        const last = group[group.length - 1];
        const min = group[0].left - own.left;
        const max = last.left + last.width - own.left - own.width;
        const raw = pointerX - startX + list.scrollLeft - drag.startScroll;
        const offset = Math.min(max, Math.max(min, raw));
        const center = own.left + own.width / 2 + offset;
        let to = group.filter((item, i) => i !== from && item.left + item.width / 2 < center).length;
        // A wider tab stops at the edge before its centre reaches a narrower one.
        if (offset === max && raw > 0) to = group.length - 1;
        if (offset === min && raw < 0) to = 0;
        drag.to = to;
        slot.style.transform = `translateX(${offset}px)`;
        group.forEach(({ el }, i) => {
          if (i === from) return;
          const shift = i > from && i <= to ? -step : i < from && i >= to ? step : 0;
          el.style.transform = shift ? `translateX(${shift}px)` : '';
        });
      };

      const autoScroll = () => {
        const rect = list.getBoundingClientRect();
        const direction = pointerX < rect.left + EDGE_PX ? -1 : pointerX > rect.right - EDGE_PX ? 1 : 0;
        if (direction && list.scrollWidth > list.clientWidth) {
          list.scrollLeft += direction * SCROLL_STEP_PX;
          follow();
        }
        frame = window.requestAnimationFrame(autoScroll);
      };

      const lift = () => {
        const startScroll = list.scrollLeft;
        const group = slotsOf(list)
          .filter((el) => el.hasAttribute('data-pinned') === slot.hasAttribute('data-pinned'))
          .map((el) => {
            const rect = el.getBoundingClientRect();
            return { el, left: rect.left + startScroll, width: rect.width };
          });
        const from = group.findIndex((item) => item.el === slot);
        const gap = group.length > 1 ? group[1].left - group[0].left - group[0].width : 0;
        drag = { group, from, to: from, step: group[from].width + gap, startScroll };
        for (const { el } of group) {
          el.style.transition = el === slot || reducedMotion() ? '' : SLIDE;
        }
        slot.setAttribute('data-dragging', '');
        slot.setAttribute('data-held', '');
        list.style.scrollBehavior = 'auto';
        frame = window.requestAnimationFrame(autoScroll);
      };

      const finish = (commit: boolean) => {
        window.cancelAnimationFrame(frame);
        const done = drag;
        drag = null;
        if (!done) return;
        list.style.scrollBehavior = '';
        slot.removeAttribute('data-held');
        const id = slot.getAttribute('data-tab-slot') as string;
        glide(
          list,
          () => {
            if (commit && done.to !== done.from) flushSync(() => onMoveRef.current?.(id, done.to));
          },
          slot,
        );
      };

      const move = (e: PointerEvent) => {
        if (e.pointerId !== down.pointerId || cancelled) return;
        pointerX = e.clientX;
        if (!drag) {
          if (Math.abs(pointerX - startX) < THRESHOLD_PX) return;
          lift();
        }
        follow();
      };
      const release = () => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        window.removeEventListener('pointercancel', abort);
        window.removeEventListener('keydown', escape, true);
        window.removeEventListener('blur', abort);
        abortRef.current = null;
      };
      const up = (e: PointerEvent) => {
        if (e.pointerId !== down.pointerId) return;
        const dragged = drag !== null || cancelled;
        release();
        if (dragged) swallowClick();
        finish(true);
      };
      const abort = () => {
        release();
        finish(false);
      };
      const escape = (e: KeyboardEvent) => {
        const { key } = e;
        if (key !== 'Escape' || !drag) return;
        e.preventDefault();
        e.stopPropagation();
        cancelled = true;
        finish(false);
      };

      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
      window.addEventListener('pointercancel', abort);
      window.addEventListener('keydown', escape, true);
      window.addEventListener('blur', abort);
      abortRef.current = abort;
    },
    [listRef],
  );
}
