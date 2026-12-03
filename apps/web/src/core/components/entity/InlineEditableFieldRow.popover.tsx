'use client';

// ---------------------------------------------------------------------------
// InlinePopover — lightweight anchored panel for array/image inline edit.
// ---------------------------------------------------------------------------

import {
  useEffect,
  useLayoutEffect,
  useState,
  type ReactNode,
  type RefObject,
} from 'react';
import { createPortal } from 'react-dom';

export interface InlinePopoverProps {
  anchorRef: RefObject<HTMLElement | null>;
  onClose: () => void;
  title?: string;
  children: ReactNode;
}

export default function InlinePopover({
  anchorRef,
  onClose,
  title,
  children,
}: InlinePopoverProps) {
  const [coords, setCoords] = useState<{ top: number; left: number } | null>(
    null,
  );

  useLayoutEffect(() => {
    const place = () => {
      const el = anchorRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const width = 320;
      const left = Math.min(
        Math.max(8, rect.left),
        window.innerWidth - width - 8,
      );
      setCoords({ top: rect.bottom + 4, left });
    };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [anchorRef]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (anchorRef.current?.contains(target)) return;
      const pop = document.querySelector('[data-testid="inline-popover"]');
      if (pop?.contains(target)) return;
      onClose();
    };
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('mousedown', onPointerDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('mousedown', onPointerDown);
    };
  }, [anchorRef, onClose]);

  if (!coords || typeof document === 'undefined') return null;

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={title}
      data-testid="inline-popover"
      style={{ top: coords.top, left: coords.left }}
      className="fixed z-50 w-80 rounded-md border border-border-subtle bg-surface p-3 shadow-md"
    >
      {title ? (
        <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-text-muted">
          {title}
        </p>
      ) : null}
      {children}
    </div>,
    document.body,
  );
}
