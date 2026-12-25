'use client';

// ---------------------------------------------------------------------------
// ConfirmDialog.tsx — In-app confirmation modal (PR6: UX-004 + A11Y-004).
//
// Thin wrapper around the canonical Modal (FE-001 from PR4). Owns the
// imperative `useConfirm()` hook for promise-based call sites; renders the
// Cancel/Confirm footer with optional destructive accent.
//
// Why wrap Modal:
//   - Single source of truth for focus trap, Escape, backdrop click,
//     scroll lock, and focus restore (A11Y-004).
//   - Inherits `description` + `aria-describedby` contract (FE-002).
//   - Title rendering uses Modal's `text-lg font-semibold` chrome — the
//     legacy `text-xs font-bold uppercase` header has been removed.
//
// API surface preserved:
//   - `useConfirm()` returns `{ showConfirm, dialog }`.
//   - `showConfirm({ title, message, confirmLabel?, cancelLabel?, destructive?, description? })`.
//   - `ConfirmDialog` named export accepts the same props plus `open` /
//     `onClose` so consumers that need controlled rendering can use it
//     directly (and so the ESLint `local/modal-description-required` rule
//     sees a `description` attribute).
// ---------------------------------------------------------------------------

import {
  useCallback,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import Modal from './Modal';

export interface ConfirmOptions {
  title: string;
  message: ReactNode;
  /**
   * Accessible description forwarded to the underlying Modal. Wired to
   * `aria-describedby`. Required by the `local/modal-description-required`
   * ESLint rule for production surfaces (or annotate the file with
   * `// modal-no-description: <reason>`).
   */
  description?: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  destructive?: boolean;
}

interface DialogState extends ConfirmOptions {
  resolve: (ok: boolean) => void;
}

const DEFAULT_CONFIRM = 'Confirmar';
const DEFAULT_CANCEL = 'Cancelar';

// Hydration gate: SSR cannot portal into `document.body` (it doesn't exist),
// so the Modal only mounts client-side. We use `useSyncExternalStore` so
// the server snapshot returns `false` and the client snapshot returns
// `true` after mount, avoiding the cascading-render antipattern flagged by
// the react-hooks/set-state-in-effect rule.
const emptySubscribe = (): (() => void) => () => undefined;
function getClientSnapshot(): true {
  return true;
}
function getServerSnapshot(): false {
  return false;
}

export function useConfirm(): {
  showConfirm: (opts: ConfirmOptions) => Promise<boolean>;
  dialog: ReactNode;
} {
  const [state, setState] = useState<DialogState | null>(null);
  const mounted = useSyncExternalStore(
    emptySubscribe,
    getClientSnapshot,
    getServerSnapshot,
  );

  const showConfirm = useCallback((opts: ConfirmOptions) => {
    return new Promise<boolean>((resolve) => {
      setState({ ...opts, resolve });
    });
  }, []);

  const close = useCallback((ok: boolean) => {
    setState((prev) => {
      if (prev) prev.resolve(ok);
      return null;
    });
  }, []);

  const dialog =
    state && mounted ? (
      <ConfirmDialog
        open
        onClose={() => close(false)}
        title={state.title}
        description={state.description}
        message={state.message}
        confirmLabel={state.confirmLabel ?? DEFAULT_CONFIRM}
        cancelLabel={state.cancelLabel ?? DEFAULT_CANCEL}
        destructive={state.destructive ?? false}
        onConfirm={() => close(true)}
        onCancel={() => close(false)}
      />
    ) : null;

  return { showConfirm, dialog };
}

export interface ConfirmDialogProps {
  /** Controls visibility. When false, renders nothing. */
  open: boolean;
  onClose: () => void;
  title: string;
  /**
   * Accessible description forwarded to the underlying Modal. Required by
   * the `local/modal-description-required` ESLint rule for production
   * surfaces (or annotate the file with
   * `// modal-no-description: <reason>`).
   */
  description?: ReactNode;
  message: ReactNode;
  onConfirm: () => void;
  onCancel: () => void;
  confirmLabel?: string;
  cancelLabel?: string;
  /** When true, the confirm button is rendered with destructive (red) styling. */
  destructive?: boolean;
}

export function ConfirmDialog({
  open,
  onClose,
  title,
  description,
  message,
  onConfirm,
  onCancel,
  confirmLabel = DEFAULT_CONFIRM,
  cancelLabel = DEFAULT_CANCEL,
  destructive = false,
}: ConfirmDialogProps) {
  const confirmBtnClass = destructive
    ? 'min-h-11 px-3 py-1 text-sm font-semibold rounded-lg sm:min-h-9 bg-status-danger text-surface hover:opacity-90 focus:outline-none focus:ring-2 focus:ring-status-danger'
    : 'min-h-11 px-3 py-1 text-sm font-semibold rounded-lg sm:min-h-9 bg-primary text-surface hover:opacity-90 focus:outline-none focus:ring-2 focus:ring-primary';

  const cancelBtnClass =
    'min-h-11 px-3 py-1 text-sm font-semibold rounded-lg sm:min-h-9 border border-border-subtle text-text-main hover:bg-surface-alt focus:outline-none focus:ring-2 focus:ring-primary';

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={title}
      description={description}
      size="sm"
    >
      {/* The band of buttons reaches the edges of the window, like the footer of a Modal. */}
      <div data-testid="confirm-dialog" className="-mx-5 -mb-3">
        <div className="px-5 pb-4 pt-1 text-sm text-text-main">{message}</div>
        <div className="flex justify-end gap-2 border-t border-border-subtle bg-surface-alt px-5 py-3">
          <button type="button" onClick={onCancel} className={cancelBtnClass}>
            {cancelLabel}
          </button>
          <button type="button" onClick={onConfirm} className={confirmBtnClass} data-autofocus>
            {confirmLabel}
          </button>
        </div>
      </div>
    </Modal>
  );
}
