'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { MoreHorizontal, type LucideIcon } from 'lucide-react';
import { setupIconBtn } from './controls';

export type SetupRowMenuItem = {
  label: string;
  icon: LucideIcon;
  onSelect: () => void;
  /** Takes something away: red, after a divider. */
  danger?: boolean;
  disabled?: boolean;
  /** Why it is disabled. */
  title?: string;
};

const WIDTH = 176;

/**
 * The «···» of a row. The menu renders in <body> with fixed coordinates: a table that scrolls sideways
 * would otherwise cut it. It follows its button when something scrolls. Escape and a click outside close
 * it, and the focus goes back to the button.
 */
export function SetupRowMenu({ label, items }: { label: string; items: ReadonlyArray<SetupRowMenuItem> }) {
  const [at, setAt] = useState<{ top: number; left: number } | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const open = at !== null;

  /** Under the button, or over it when it does not fit; right edges aligned. */
  const place = useCallback(() => {
    const box = button.current?.getBoundingClientRect();
    if (!box) return;
    const height = items.length * 44 + 16;
    const fitsBelow = box.bottom + 4 + height <= window.innerHeight;
    setAt({
      top: fitsBelow ? box.bottom + 4 : Math.max(8, box.top - 4 - height),
      left: Math.max(8, box.right - WIDTH),
    });
  }, [items.length]);

  const close = useCallback((refocus: boolean) => {
    setAt(null);
    if (refocus) button.current?.focus();
  }, []);

  useEffect(() => {
    if (!open) return;
    menu.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus({ preventScroll: true });
    const away = (event: MouseEvent) => {
      const target = event.target as Node;
      if (!menu.current?.contains(target) && !button.current?.contains(target)) close(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        close(true);
        return;
      }
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
      event.preventDefault();
      const all = [...(menu.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [])];
      const now = all.indexOf(document.activeElement as HTMLButtonElement);
      all[(now + (event.key === 'ArrowDown' ? 1 : -1) + all.length) % all.length]?.focus();
    };
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', onKeyDown);
    window.addEventListener('scroll', place, true);
    window.addEventListener('resize', place);
    return () => {
      document.removeEventListener('mousedown', away);
      document.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('scroll', place, true);
      window.removeEventListener('resize', place);
    };
  }, [open, close, place]);

  const toggle = () => (open ? close(false) : place());

  return (
    <>
      <button
        ref={button}
        type="button"
        aria-label={`Acciones de «${label}»`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={toggle}
        className={setupIconBtn}
      >
        <MoreHorizontal aria-hidden="true" className="size-4" />
      </button>
      {at
        ? createPortal(
            <div
              ref={menu}
              role="menu"
              aria-label={`Acciones de «${label}»`}
              data-tone="neutral"
              onClick={(event) => event.stopPropagation()}
              style={{ top: at.top, left: at.left, width: WIDTH }}
              className="fixed z-[90] overflow-hidden rounded-lg border border-border-subtle bg-surface py-1 shadow-modal"
            >
              {items.map(({ label: text, icon: Icon, onSelect, danger, disabled, title }) => (
                <React.Fragment key={text}>
                  {danger ? <hr className="my-1 border-border-subtle" /> : null}
                  <button
                    type="button"
                    role="menuitem"
                    disabled={disabled}
                    title={title}
                    onClick={() => {
                      close(true);
                      onSelect();
                    }}
                    className={`flex min-h-11 w-full items-center gap-2 px-3 text-left text-sm hover:bg-surface-workspace/60 focus-visible:bg-surface-workspace/60 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-60 sm:min-h-9 ${danger ? 'text-status-danger' : 'text-text-main'}`}
                  >
                    <Icon aria-hidden="true" className="size-4" />
                    {text}
                  </button>
                </React.Fragment>
              ))}
            </div>,
            document.body,
          )
        : null}
    </>
  );
}
