'use client';

import { useCallback, useEffect, useMemo, useRef } from 'react';
import type React from 'react';

/** Close when dragged past this share of the sheet height… */
export const DRAG_CLOSE_RATIO = 0.3;
/** …or when flicked faster than this (px/ms) after at least `FLICK_MIN_PX`. */
const FLICK_VELOCITY = 0.6;
const FLICK_MIN_PX = 48;

/**
 * Grabber behaviour of the mobile sheet. The drag writes `transform` / `opacity` straight to the
 * DOM (no re-render per move); on release it either closes or snaps back through the CSS
 * transition.
 */
export function useSheetDrag(
  sheetRef: React.RefObject<HTMLElement | null>,
  scrimRef: React.RefObject<HTMLElement | null>,
  onClose: () => void,
) {
  const state = useRef<{ id: number; startY: number; startT: number; dy: number } | null>(null);

  const apply = useCallback(
    (dy: number, dragging: boolean) => {
      const sheet = sheetRef.current;
      const scrim = scrimRef.current;
      if (sheet) {
        sheet.dataset.dragging = dragging ? 'true' : 'false';
        sheet.style.transform = dy > 0 ? `translateY(${dy}px)` : '';
      }
      if (scrim) {
        scrim.dataset.dragging = dragging ? 'true' : 'false';
        const height = sheet?.getBoundingClientRect().height || window.innerHeight;
        scrim.style.opacity = dy > 0 ? String(Math.max(0, 1 - dy / height)) : '';
      }
    },
    [sheetRef, scrimRef],
  );

  return useMemo(
    () => ({
      onPointerDown(event: React.PointerEvent<HTMLElement>) {
        state.current = { id: event.pointerId, startY: event.clientY, startT: event.timeStamp, dy: 0 };
        try {
          event.currentTarget.setPointerCapture?.(event.pointerId);
        } catch {
          /* capture is best effort */
        }
      },
      onPointerMove(event: React.PointerEvent<HTMLElement>) {
        const drag = state.current;
        if (!drag || drag.id !== event.pointerId) return;
        drag.dy = Math.max(0, event.clientY - drag.startY);
        apply(drag.dy, true);
      },
      onPointerUp(event: React.PointerEvent<HTMLElement>) {
        const drag = state.current;
        if (!drag || drag.id !== event.pointerId) return;
        state.current = null;
        const height = sheetRef.current?.getBoundingClientRect().height || window.innerHeight;
        const velocity = drag.dy / Math.max(event.timeStamp - drag.startT, 1);
        const close =
          drag.dy > height * DRAG_CLOSE_RATIO || (drag.dy >= FLICK_MIN_PX && velocity > FLICK_VELOCITY);
        apply(0, false); // hand the position back to CSS: it animates to open or to closed
        if (close) onClose();
      },
      onPointerCancel(event: React.PointerEvent<HTMLElement>) {
        if (state.current?.id !== event.pointerId) return;
        state.current = null;
        apply(0, false);
      },
    }),
    [apply, onClose, sheetRef],
  );
}

interface SheetEffectsArgs {
  mobile: boolean;
  open: boolean;
  sheetRef: React.RefObject<HTMLElement | null>;
  portalEl: HTMLElement | null;
  setPortalEl: (el: HTMLElement | null) => void;
  /** False when AppShell embeds VantiOS inside its shared bottom bar and manages bottom padding. */
  reserveTabSpace?: boolean;
}

/**
 * Mobile-only side effects: the portal node under <body>, tab-bar space reservation, inert
 * background + scroll lock while open, and the composer following the virtual keyboard through
 * `visualViewport` (`--vantios-kb` on the sheet).
 */
export function useSheetEffects({
  mobile,
  open,
  sheetRef,
  portalEl,
  setPortalEl,
  reserveTabSpace = true,
}: SheetEffectsArgs) {
  useEffect(() => {
    if (!mobile) return;
    const node = document.createElement('div');
    node.setAttribute('data-vantios-portal', '');
    document.body.appendChild(node);
    setPortalEl(node);
    if (reserveTabSpace) {
      document.documentElement.setAttribute('data-vantios-tab', 'true');
    }
    return () => {
      document.documentElement.removeAttribute('data-vantios-tab');
      setPortalEl(null);
      node.remove();
    };
  }, [mobile, reserveTabSpace, setPortalEl]);

  useEffect(() => {
    if (!mobile || !open || !portalEl) return;
    const inerted: HTMLElement[] = [];
    for (const child of Array.from(document.body.children)) {
      if (child === portalEl || !(child instanceof HTMLElement) || child.hasAttribute('inert')) continue;
      child.setAttribute('inert', '');
      inerted.push(child);
    }
    const body = document.body;
    const previousOverflow = body.style.overflow;
    body.style.overflow = 'hidden';
    return () => {
      for (const el of inerted) el.removeAttribute('inert');
      body.style.overflow = previousOverflow;
    };
  }, [mobile, open, portalEl]);

  useEffect(() => {
    const vv = typeof window !== 'undefined' ? window.visualViewport : null;
    if (!mobile || !open || !vv) return;
    const sheet = sheetRef.current;
    if (!sheet) return;
    const sync = () => {
      const covered = Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop));
      sheet.style.setProperty('--vantios-kb', `${covered}px`);
      sheet.dataset.keyboard = covered > 80 ? 'true' : 'false';
    };
    sync();
    vv.addEventListener('resize', sync);
    vv.addEventListener('scroll', sync);
    return () => {
      vv.removeEventListener('resize', sync);
      vv.removeEventListener('scroll', sync);
      sheet.style.removeProperty('--vantios-kb');
    };
  }, [mobile, open, portalEl, sheetRef]);
}
