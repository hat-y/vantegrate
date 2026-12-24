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
  /** `form` (600px), `lines` (760px) and `edit` (880px) are the windows of a record. */
  size?: 'sm' | 'md' | 'lg' | 'xl' | 'form' | 'lines' | 'edit';
  /** The description is only read aloud: the window says enough with its title and fields. */
  hideDescription?: boolean;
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
  form: 'max-w-[600px]',
  lines: 'max-w-[760px]',
  edit: 'max-w-[880px]',
};

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])';

// The open dialogs, the last one on top: only it answers Escape and Tab.
const openDialogs: string[] = [];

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
  hideDescription = false,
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

  useEffect(() => {
    if (!open) return;
    openDialogs.push(titleId);
    return () => {
      openDialogs.splice(openDialogs.indexOf(titleId), 1);
    };
  }, [open, titleId]);

  const handleKeyDown = useCallback(
    (event: KeyboardEvent) => {
      if (openDialogs.at(-1) !== titleId) return;
      if (event.key === 'Escape') {
        // A list of options that closes with Escape keeps it for itself.
        if (event.defaultPrevented) return;
        onClose();
        return;
      }
      if (event.key !== 'Tab' || !panelRef.current) return;

      const focusables = [...panelRef.current.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
        // Inside a closed «Más datos» only its summary is reachable.
        (el) => el.tagName === 'SUMMARY' || !el.closest('details:not([open])'),
      );
      if (focusables.length === 0) return;

      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement as HTMLElement | null;

      // Focus may be outside: a control that was disabled while saving drops it on the page.
      const outside = !panelRef.current.contains(active);
      if (event.shiftKey) {
        if (active === first || outside) {
          event.preventDefault();
          last.focus();
        }
      } else if (active === last || outside) {
        event.preventDefault();
        first.focus();
      }
    },
    [onClose, titleId],
  );

  useEffect(() => {
    if (!open) return;
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [open, handleKeyDown]);

  // ⌘ or Ctrl+Enter is the submit button of the window on top, before the control under the
  // cursor takes the key. A field with something left to solve answers it itself.
  useEffect(() => {
    if (!open) return;
    const save = (event: KeyboardEvent) => {
      if (event.key !== 'Enter' || !(event.metaKey || event.ctrlKey)) return;
      if (openDialogs.at(-1) !== titleId) return;
      if ((event.target as Element).hasAttribute?.('data-problem')) return;
      const submit = panelRef.current?.querySelector<HTMLButtonElement>('button[type="submit"]');
      if (!submit) return;
      event.preventDefault();
      event.stopPropagation();
      submit.click();
    };
    document.addEventListener('keydown', save, true);
    return () => document.removeEventListener('keydown', save, true);
  }, [open, titleId]);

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
      const first = root.querySelector<HTMLElement>('[data-autofocus]');
      // With nothing to focus yet in the body, the dialog still takes the focus (its close button).
      (first ?? root.querySelector<HTMLElement>(FOCUSABLE) ?? panel.querySelector<HTMLElement>(FOCUSABLE))?.focus();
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
      // React carries events out of a portal to whoever rendered it, a form or a row behind:
      // what happens in a window stays in it. Escape, Tab and modifier keys still reach the
      // listeners of the document.
      onClick={(event) => {
        event.stopPropagation();
        onClose();
      }}
      onKeyDown={(event) => {
        const { key, metaKey, ctrlKey } = event;
        if (key === 'Enter' || (key !== 'Escape' && key !== 'Tab' && !metaKey && !ctrlKey)) {
          event.stopPropagation();
        }
      }}
      onSubmit={(event) => event.stopPropagation()}
      data-testid="modal-shell-root"
      data-mobile-sheet={mobileSheet ? 'true' : undefined}
    >
      <div className="absolute inset-0 bg-black/50" data-testid="modal-shell-backdrop" />

      <div
        ref={panelRef}
        className={`relative flex w-full ${maxWidth} mx-4 max-h-[calc(100dvh-3rem)] flex-col overflow-hidden bg-surface border border-border-subtle rounded-xl shadow-modal animate-modal-enter outline-none${sheetPanel}`}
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
                className={hideDescription ? 'sr-only' : 'text-sm text-text-muted mt-1'}
              >
                {description}
              </p>
            ) : null}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar"
            className="inline-flex items-center justify-center text-text-muted hover:text-text-main hover:bg-surface-alt transition-colors size-11 shrink-0 p-1 rounded focus:outline-none focus:ring-2 focus:ring-primary"
            data-testid="modal-shell-close"
          >
            <X className="size-5" aria-hidden="true" strokeWidth={2} />
          </button>
        </header>
        <div
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 py-3"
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
