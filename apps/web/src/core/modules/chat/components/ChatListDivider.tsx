'use client';

/**
 * Draggable list/thread divider (WAI-ARIA window splitter).
 * The list follows the pointer (`onPreview`) and the width is saved on release; the keyboard
 * (arrows ±16, Home = min, End = max) commits on every key.
 */

import { useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { KEY_STEP, LIST_DEFAULT, LIST_MIN, clampListWidth } from './chatConsoleModel';

export interface ChatListDividerProps {
  value: number;
  max: number;
  onCommit: (next: number) => void;
  onPreview: (width: number) => void;
}

export default function ChatListDivider({
  value,
  max,
  onCommit,
  onPreview,
}: ChatListDividerProps) {
  const [dragWidth, setDragWidth] = useState<number | null>(null);
  const start = useRef<{ x: number; width: number } | null>(null);
  const shown = dragWidth ?? value;

  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key === 'Escape' && start.current) {
      e.preventDefault();
      onPreview(start.current.width);
      start.current = null;
      setDragWidth(null);
      return;
    }
    let next: number;
    if (e.key === 'ArrowLeft') next = shown - KEY_STEP;
    else if (e.key === 'ArrowRight') next = shown + KEY_STEP;
    else if (e.key === 'Home') next = LIST_MIN;
    else if (e.key === 'End') next = max;
    else return;
    e.preventDefault();
    onCommit(next);
  }

  function onPointerDown(e: PointerEvent<HTMLDivElement>) {
    if (e.button > 0) return;
    start.current = { x: e.clientX, width: value };
    e.currentTarget.setPointerCapture?.(e.pointerId);
  }

  function onPointerMove(e: PointerEvent<HTMLDivElement>) {
    if (!start.current) return;
    const next = clampListWidth(start.current.width + (e.clientX - start.current.x), max);
    setDragWidth(next);
    onPreview(next);
  }

  function endDrag() {
    if (start.current && dragWidth !== null) onCommit(dragWidth);
    start.current = null;
    setDragWidth(null);
  }

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="Cambiar el ancho de la lista"
      aria-valuemin={LIST_MIN}
      aria-valuenow={Math.round(Math.min(shown, max))}
      aria-valuemax={max}
      aria-valuetext={`${Math.round(Math.min(shown, max))} píxeles de ancho para la lista`}
      tabIndex={0}
      title="Arrastrá para cambiar el ancho · doble clic para restaurar"
      onKeyDown={onKeyDown}
      onMouseDown={(e) => {
        // Otherwise the browser selects text, drags the link beside it and cancels the pointer.
        e.preventDefault();
        e.currentTarget.focus({ preventScroll: true });
      }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onDoubleClick={() => onCommit(LIST_DEFAULT)}
      className="group grid w-3 shrink-0 cursor-col-resize touch-none place-items-center rounded-[var(--radius-default)] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus"
    >
      <span
        aria-hidden
        className={`w-1 rounded-sm transition-colors ${
          dragWidth === null ? 'h-10 bg-border-strong group-hover:bg-text-muted' : 'h-full bg-primary'
        }`}
      />
    </div>
  );
}
