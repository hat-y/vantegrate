'use client';

/**
 * ChatThreadMenu — the ⋮ menu of the thread header. A popover on laptop and
 * desktop, a bottom sheet on phone. Arrow keys move, Escape closes and returns
 * focus to the trigger, an item closes the menu first and then acts.
 */

import { useEffect, useRef, useState } from 'react';
import { EllipsisVertical, FileText, Image as ImageIcon, Info, ListTree, UserPlus } from 'lucide-react';
import { useChatConsoleChrome, type DrawerTab } from './ChatConsoleChrome';

const ITEMS: { tab: DrawerTab; label: string; Icon: typeof Info; phoneOnly?: boolean }[] = [
  { tab: 'detalles', label: 'Detalles', Icon: Info, phoneOnly: true },
  { tab: 'resumen', label: 'Resumen', Icon: FileText },
  { tab: 'registro', label: 'Registro', Icon: ListTree },
  { tab: 'multimedia', label: 'Multimedia', Icon: ImageIcon },
];

export default function ChatThreadMenu({
  heading,
  onAssign,
}: {
  heading?: string;
  /** Opens the assign panel; no "Asignar" item without it. */
  onAssign?: () => void;
}) {
  const { breakpoint, openDrawer } = useChatConsoleChrome();
  const phone = breakpoint === 'phone';
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (open) menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!menuRef.current?.contains(t) && !triggerRef.current?.contains(t)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  function close(refocus: boolean) {
    setOpen(false);
    if (refocus) triggerRef.current?.focus();
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    const items = [...(menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
    const i = items.indexOf(document.activeElement as HTMLElement);
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      items[(i + 1) % items.length]?.focus();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      items[(i - 1 + items.length) % items.length]?.focus();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      close(true);
    } else if (e.key === 'Tab') {
      close(false);
    }
  }

  const size = phone ? 'h-11 w-11' : 'h-8 w-8';
  return (
    <div className="relative">
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label="Más acciones"
        title="Más acciones"
        onClick={() => setOpen((o) => !o)}
        className={`inline-flex ${size} items-center justify-center rounded-lg border border-border-strong bg-surface hover:bg-surface-alt`}
      >
        <EllipsisVertical className="h-4 w-4" aria-hidden />
      </button>
      {open ? (
        <>
          {phone ? (
            <div aria-hidden className="fixed inset-0 z-40 bg-deep-navy/50" onClick={() => close(false)} />
          ) : null}
          <div
            ref={menuRef}
            role="menu"
            aria-label="Más acciones"
            onKeyDown={onKeyDown}
            className={`z-50 bg-surface p-1 shadow-modal ${
              phone
                ? 'fixed inset-x-0 bottom-0 max-h-[80dvh] overflow-auto rounded-t-xl p-2 pb-[calc(0.5rem+env(safe-area-inset-bottom))]'
                : 'absolute right-0 top-full mt-1 min-w-[200px] rounded-lg border border-border-subtle'
            }`}
          >
            {phone && heading ? (
              <p className="px-2 py-2 text-xs font-medium tracking-wide text-text-muted">{heading}</p>
            ) : null}
            {onAssign ? (
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  close(true);
                  onAssign();
                }}
                className={`flex w-full items-center gap-2 rounded text-left hover:bg-surface-alt focus-visible:bg-surface-alt ${
                  phone ? 'h-11 px-2 text-base' : 'h-8 px-2 text-sm'
                }`}
              >
                <UserPlus className="h-4 w-4" aria-hidden />
                Asignar
              </button>
            ) : null}
            {ITEMS.filter((it) => phone || !it.phoneOnly).map(({ tab, label, Icon }) => (
              <button
                key={tab}
                type="button"
                role="menuitem"
                onClick={() => {
                  close(true);
                  openDrawer(tab, triggerRef.current);
                }}
                className={`flex w-full items-center gap-2 rounded text-left hover:bg-surface-alt focus-visible:bg-surface-alt ${
                  phone ? 'h-11 px-2 text-base' : 'h-8 px-2 text-sm'
                }`}
              >
                <Icon className="h-4 w-4" aria-hidden />
                {label}
              </button>
            ))}
          </div>
        </>
      ) : null}
    </div>
  );
}
