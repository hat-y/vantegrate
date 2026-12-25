'use client';

/** A button that opens a `role="menu"`, by click or keyboard. */

import { useEffect, useState, type ReactNode } from 'react';
import { useMenuKeyboard } from '@/core/hooks/useMenuKeyboard';

export const MENU_BUTTON =
  'inline-flex h-11 items-center gap-2 rounded-md border border-border-subtle bg-surface px-3 text-sm font-semibold text-text-main hover:border-primary/40 hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 disabled:opacity-50 sm:h-9';

export const MENU_ITEM =
  'flex min-h-11 w-full items-center gap-3 rounded-md px-3 py-2 text-left hover:bg-surface-alt focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary/40';

export function MenuText({ title, hint }: { title: string; hint?: string }) {
  return (
    <span className="min-w-0">
      <span className="block text-sm font-semibold text-text-main">{title}</span>
      {hint ? <span className="block text-xs text-text-muted">{hint}</span> : null}
    </span>
  );
}

export default function ActionMenu({
  label,
  ariaLabel,
  note,
  children,
  className = '',
  buttonClassName = MENU_BUTTON,
  buttonProps,
  disabled,
}: {
  label: ReactNode;
  ariaLabel?: string;
  note?: string;
  children: (close: () => void) => ReactNode;
  className?: string;
  buttonClassName?: string;
  buttonProps?: Record<string, string>;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const { triggerRef, menuRef, onTriggerKeyDown, onMenuKeyDown, returnFocus } = useMenuKeyboard(open, setOpen);

  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (!triggerRef.current?.parentElement?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [open, triggerRef]);

  return (
    <div className={`relative ${className}`}>
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={ariaLabel}
        disabled={disabled}
        className={buttonClassName}
        onClick={() => setOpen((v) => !v)}
        onKeyDown={onTriggerKeyDown}
        {...buttonProps}
      >
        {label}
      </button>
      {open ? (
        <div
          ref={menuRef}
          role="menu"
          onKeyDown={onMenuKeyDown}
          className="absolute right-0 top-full z-40 mt-1 max-sm:z-[60] w-72 max-w-[calc(100vw-2rem)] rounded-xl border border-border-subtle bg-surface p-1 shadow-modal max-sm:fixed max-sm:inset-x-2 max-sm:bottom-2 max-sm:top-auto max-sm:w-auto max-sm:max-w-none max-sm:pb-[env(safe-area-inset-bottom)]"
        >
          {note ? (
            <p role="presentation" className="border-b border-border-subtle px-3 py-2 text-xs text-text-muted">
              {note}
            </p>
          ) : null}
          {children(() => {
            returnFocus();
            setOpen(false);
          })}
        </div>
      ) : null}
    </div>
  );
}
