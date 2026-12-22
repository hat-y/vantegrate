'use client';

/**
 * Small presentational pieces shared by the Arconte screens: buttons, card, popover dismissal.
 * Colors and radii come only from the design-system tokens (Tailwind theme of `sellium.css`).
 */

import { useEffect, useRef, type ComponentPropsWithRef, type ReactNode } from 'react';

export const FOCUS =
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 focus-visible:ring-offset-1';

type Variant = 'default' | 'primary' | 'danger' | 'ghost';

const VARIANT: Record<Variant, string> = {
  default:
    'border border-border-subtle bg-surface text-text-main hover:border-primary/40 text-sm px-4',
  primary:
    'border border-primary bg-primary text-white hover:bg-primary/90 shadow-sm text-sm px-4',
  danger:
    'border border-status-danger/45 bg-surface text-status-danger hover:bg-status-danger-soft text-xs px-3',
  ghost: 'border border-transparent bg-transparent text-text-main hover:bg-surface-alt text-xs px-3',
};

interface BtnProps extends ComponentPropsWithRef<'button'> {
  variant?: Variant;
  size?: 'md' | 'sm' | 'icon';
}

export function Btn({ variant = 'default', size = 'md', className, type = 'button', ...rest }: BtnProps) {
  const sizing =
    size === 'sm'
      ? 'min-h-11 !px-2 !text-xs sm:min-h-9'
      : size === 'icon'
        ? 'size-11 shrink-0 !px-0 justify-center sm:size-9'
        : 'min-h-11 sm:min-h-9';
  return (
    <button
      type={type}
      className={[
        'inline-flex items-center justify-center gap-1.5 rounded-md font-semibold whitespace-nowrap transition-colors',
        'disabled:cursor-not-allowed disabled:border-border-subtle disabled:bg-surface-alt disabled:text-text-muted disabled:shadow-none disabled:hover:bg-surface-alt',
        FOCUS,
        VARIANT[variant],
        sizing,
        className ?? '',
      ].join(' ')}
      {...rest}
    />
  );
}

export function Card({
  children,
  className,
  ...rest
}: { children: ReactNode; className?: string } & React.HTMLAttributes<HTMLElement>) {
  return (
    <section
      className={[
        'min-w-0 overflow-hidden rounded-xl border border-border-subtle bg-surface shadow-card',
        className ?? '',
      ].join(' ')}
      {...rest}
    >
      {children}
    </section>
  );
}

const FOCUSABLE = 'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])';

/** Keeps Tab inside the open panel and returns focus to whatever opened it. */
export function useFocusTrap<T extends HTMLElement>(open: boolean) {
  const ref = useRef<T>(null);
  useEffect(() => {
    if (!open) return;
    const root = ref.current;
    if (!root) return;
    const previous = document.activeElement as HTMLElement | null;
    const items = () =>
      [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => !el.hasAttribute('disabled'));
    items()[0]?.focus();
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key !== 'Tab') return;
      const list = items();
      if (list.length === 0) return;
      const first = list[0];
      const last = list[list.length - 1];
      if (ev.shiftKey && document.activeElement === first) {
        ev.preventDefault();
        last.focus();
      } else if (!ev.shiftKey && document.activeElement === last) {
        ev.preventDefault();
        first.focus();
      }
    };
    root.addEventListener('keydown', onKeyDown);
    return () => {
      root.removeEventListener('keydown', onKeyDown);
      if (previous && previous.isConnected) previous.focus();
    };
  }, [open]);
  return ref;
}

/** Closes a popover on Escape and on a press outside of the returned ref's element. */
export function useDismiss(open: boolean, onClose: () => void) {
  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') onClose();
    };
    const onPress = (ev: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(ev.target as Node)) onClose();
    };
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('mousedown', onPress);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('mousedown', onPress);
    };
  }, [open, onClose]);
  return rootRef;
}

export function Pulse() {
  return <span aria-hidden="true" className="inline-block size-1.5 animate-pulse rounded-full bg-current" />;
}
