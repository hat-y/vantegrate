'use client';

import React, { useEffect, useRef, useState } from 'react';
import { ExternalLink, MoreHorizontal, Minus } from 'lucide-react';
import { setupBtn } from '../ui';

const ITEM =
  'flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-text-main hover:bg-surface-alt focus-visible:bg-surface-alt focus-visible:outline-none';

/** Row menu of one assigned set or group: «Ver» opens it, «Quitar» takes it away (after a confirm). */
export function PermissionRowMenu({
  label,
  onView,
  onRemove,
}: {
  label: string;
  onView: () => void;
  onRemove: () => void;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const away = (event: MouseEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const esc = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('mousedown', away);
      document.removeEventListener('keydown', esc);
    };
  }, [open]);

  const pick = (fn: () => void) => () => {
    setOpen(false);
    fn();
  };

  return (
    <div ref={root} className="relative inline-block text-left">
      <button
        type="button"
        aria-label={`Acciones de «${label}»`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className={`${setupBtn} px-2`}
      >
        <MoreHorizontal aria-hidden="true" className="size-4" />
      </button>
      {open ? (
        <div
          role="menu"
          aria-label={`Acciones de «${label}»`}
          className="absolute right-0 z-20 mt-1 w-40 overflow-hidden rounded-lg border border-border-subtle bg-surface py-1 shadow-modal"
        >
          <button type="button" role="menuitem" onClick={pick(onView)} className={ITEM}>
            <ExternalLink aria-hidden="true" className="size-4" />
            Ver
          </button>
          <hr className="my-1 border-border-subtle" />
          <button type="button" role="menuitem" onClick={pick(onRemove)} className={`${ITEM} text-status-danger`}>
            <Minus aria-hidden="true" className="size-4" />
            Quitar
          </button>
        </div>
      ) : null}
    </div>
  );
}
