'use client';

// ---------------------------------------------------------------------------
// Modal.tsx — reusable modal shell for entity create/edit flows.
//
// Portals to document.body so page chrome (toolbar z-20, overflow menus)
// cannot stack above the dialog. Owns Escape, Tab trap, backdrop click,
// body scroll lock, and focus restore.
// ---------------------------------------------------------------------------

import { useCallback, useEffect, useId, useRef, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import type { ReactNode } from 'react';

export interface ModalProps {
  open: boolean;
  onClose: () => void;
  title: string;
  /**
   * Accessible description rendered below the title and wired to the dialog
   * via `aria-describedby`. When omitted, no description paragraph is
   * rendered and the `aria-describedby` attribute is omitted. Required by
   * the `local/modal-description-required` ESLint rule for production
   * surfaces (or annotate the file with `// modal-no-description: <reason>`).
   */
  description?: ReactNode;
  size?: 'sm' | 'md' | 'lg' | 'xl';
  children: ReactNode;
  /** Optional sticky chrome below the scrollable body (e.g. form actions). */
  footer?: ReactNode;
  /**
   * Opt-in: below 640px the dialog becomes a full-height sheet (edge to edge, no radius) with the
   * header and the `footer` pinned and only the body scrolling. From 640px up it renders exactly
   * like the default modal. Focus trap, Escape, description and aria are unchanged.
   */
  mobileSheet?: boolean;
}

const SIZE_CLASSES: Record<NonNullable<ModalProps['size']>, string> = {
  sm: 'max-w-md',
  md: 'max-w-2xl',
  lg: 'max-w-4xl',
  xl: 'max-w-6xl',
};

// Below `sm` (640px): edge to edge, full height, no radius or border. `motion-reduce` drops the
// entrance animation on top of the global prefers-reduced-motion override.
const SHEET_PANEL_CLASSES =
  'max-sm:mx-0 max-sm:h-dvh max-sm:max-h-none max-sm:max-w-none max-sm:rounded-none max-sm:border-0 max-sm:shadow-none motion-reduce:animate-none';

const subscribeNoop = () => () => {};

export default function Modal({
  open,
  onClose,
  title,
  description,
  size = 'md',
  children,
  footer,
  mobileSheet = false,
}: ModalProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  const previouslyFocusedRef = useRef<HTMLElement | null>(null);
  const titleId = useId();
  const descriptionId = useId();
  // false on the server / hydration render, true on the client: createPortal
  // needs `document.body`.
  const mounted = useSyncExternalStore(
    subscribeNoop,
    () => true,
    () => false,
  );
  const hasDescription = description != null && description !== '';

  const handleKeyDown = useCallback(
    (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
        return;
      }
      if (event.key !== 'Tab' || !panelRef.current) return;

      const focusables = panelRef.current.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      );
      if (focusables.length === 0) return;

      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement as HTMLElement | null;

      if (event.shiftKey) {
        if (active === first || !panelRef.current.contains(active)) {
          event.preventDefault();
          last.focus();
        }
      } else if (active === last) {
        event.preventDefault();
        first.focus();
      }
    },
    [onClose],
  );

  useEffect(() => {
    if (!open) return;
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [open, handleKeyDown]);

  useEffect(() => {
    if (!open) return;
    const previouslyFocused = document.activeElement as HTMLElement | null;
    previouslyFocusedRef.current = previouslyFocused;

    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    queueMicrotask(() => {
      const panel = panelRef.current;
      if (!panel) return;
      const bodyRegion = panel.querySelector(
        '[data-testid="modal-shell-body"]',
      ) as HTMLElement | null;
      const root = bodyRegion ?? panel;
      const focusables = root.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      );
      focusables[0]?.focus();
    });

    return () => {
      document.body.style.overflow = previousOverflow;
      const prev = previouslyFocusedRef.current;
      if (prev && typeof prev.focus === 'function') prev.focus();
      previouslyFocusedRef.current = null;
    };
  }, [open]);

  if (!open || !mounted) return null;

  const maxWidth = SIZE_CLASSES[size];
  const sheetPanel = mobileSheet ? ` ${SHEET_PANEL_CLASSES}` : '';

  return createPortal(
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center"
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      aria-describedby={hasDescription ? descriptionId : undefined}
      onClick={onClose}
      data-testid="modal-shell-root"
      data-mobile-sheet={mobileSheet ? 'true' : undefined}
    >
      <div className="absolute inset-0 bg-black/50" data-testid="modal-shell-backdrop" />

      <div
        ref={panelRef}
        className={`relative flex w-full ${maxWidth} mx-4 max-h-[calc(100vh-4rem)] flex-col overflow-hidden bg-surface border border-border-subtle rounded-xl shadow-modal animate-modal-enter outline-none${sheetPanel}`}
        onClick={(event) => event.stopPropagation()}
        data-testid="modal-shell-panel"
      >
        <header className="flex shrink-0 items-center justify-between gap-3 px-5 py-3 border-b border-border-subtle">
          <div className="min-w-0">
            <h2
              id={titleId}
              className="text-xl font-semibold tracking-tight text-text-main"
            >
              {title}
            </h2>
            {hasDescription ? (
              <p
                id={descriptionId}
                className="text-sm text-text-muted mt-1"
              >
                {description}
              </p>
            ) : null}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar"
            className="inline-flex items-center justify-center text-text-muted hover:text-text-main hover:bg-surface-alt transition-colors size-11 shrink-0 p-1 sm:size-7 rounded focus:outline-none focus:ring-2 focus:ring-primary"
            data-testid="modal-shell-close"
          >
            <X className="size-5" aria-hidden="true" strokeWidth={2} />
          </button>
        </header>
        <div
          className="min-h-0 flex-1 overflow-y-auto px-5 py-3"
          data-testid="modal-shell-body"
        >
          {children}
        </div>
        {footer ? (
          <div
            className="shrink-0 border-t border-border-subtle bg-surface-alt px-5 py-3"
            data-testid="modal-shell-footer"
          >
            {footer}
          </div>
        ) : null}
      </div>
    </div>,
    document.body,
  );
}
