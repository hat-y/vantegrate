'use client';

import React, { useCallback, useEffect, useRef } from 'react';
import type { Tab, TabId } from '../types';

export interface CapFullModalProps {
  open: boolean;
  openTabs: Tab[];
  pendingTab: Tab | null;
  onCloseTab: (id: TabId) => void;
  onCancel: () => void;
}

/**
 * CapFullModal — shown when the tab cap is reached.
 *
 * Accessibility: role="dialog", aria-modal="true", focus trap, Escape to cancel,
 * click-outside (backdrop) to cancel. Pinned tabs are listed but cannot be closed.
 */
export function CapFullModal(props: CapFullModalProps) {
  const {
    open,
    openTabs,
    pendingTab,
    onCloseTab,
    onCancel,
  } = props;

  const panelRef = useRef<HTMLDivElement>(null);
  const firstFocusRef = useRef<HTMLButtonElement>(null);

  // Focus trap + Esc + click-outside.
  useEffect(() => {
    if (!open) return;

    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.preventDefault();
        onCancel();
      }
    }
    function onFocusIn(e: FocusEvent) {
      const target = e.target as Node | null;
      if (!target) return;
      if (panelRef.current && panelRef.current.contains(target)) return;
      // Outside the panel — bring focus back.
      const first = firstFocusRef.current;
      if (first) first.focus();
    }
    function onMouseDown(e: MouseEvent) {
      const target = e.target as Node | null;
      if (!target) return;
      if (panelRef.current && panelRef.current.contains(target)) return;
      onCancel();
    }
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('focusin', onFocusIn);
    document.addEventListener('mousedown', onMouseDown);
    // Initial focus.
    if (firstFocusRef.current) {
      // Use a microtask to avoid React's focus-restore warning.
      queueMicrotask(() => firstFocusRef.current?.focus());
    }
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('focusin', onFocusIn);
      document.removeEventListener('mousedown', onMouseDown);
    };
  }, [open, onCancel]);

  const handleCloseFromList = useCallback(
    (id: TabId) => {
      onCloseTab(id);
      // The reducer clears capModalPending on CLOSE, which dismisses
      // the modal automatically. Manual-retry semantics: the rejected
      // candidate is NOT auto-opened — the user must manually re-trigger
      // the launcher action.
    },
    [onCloseTab],
  );

  if (!open) return null;

  return (
    <div
      role="presentation"
      data-testid="cap-modal-backdrop"
      className="fixed inset-0 z-50 flex items-center justify-center bg-deep-navy/35 backdrop-blur-sm"
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="cap-modal-title"
        className="mx-4 w-full max-w-md rounded-lg border border-border-subtle bg-surface-alt shadow-xl"
      >
        <div className="px-5 pt-5">
          <h2 id="cap-modal-title" className="text-lg font-bold text-text-main">
            Límite de pestañas alcanzado
          </h2>
          {pendingTab && (
            <p className="mt-1 text-sm text-text-muted">
              No se puede abrir <strong>{pendingTab.label}</strong> porque ya tenés{' '}
              {openTabs.length} pestañas abiertas. Cerrá una para abrir otra.
            </p>
          )}
        </div>

        <ul className="max-h-64 overflow-y-auto px-5 py-3" role="list">
          {openTabs.map((t) => (
            <li
              key={t.id}
              className="flex items-center justify-between border-b border-border-subtle py-2 last:border-b-0"
            >
              <span className="truncate text-sm text-text-main">
                {t.pinned ? <span className="mr-2 text-xs text-text-muted">[Fijada]</span> : null}
                {t.label}
              </span>
              {t.pinned ? (
                <span className="text-xs text-text-muted" aria-disabled="true">
                  No se puede cerrar
                </span>
              ) : (
                <button
                  type="button"
                  onClick={() => handleCloseFromList(t.id)}
                  className="inline-flex items-center rounded-md bg-surface-alt px-2.5 py-1 text-xs font-semibold text-text-main hover:bg-primary-soft hover:text-primary"
                  aria-label={`Cerrar ${t.label}`}
                >
                  Cerrar
                </button>
              )}
            </li>
          ))}
        </ul>

        <div className="flex items-center justify-end gap-2 border-t border-border-subtle px-5 py-3">
          <button
            ref={firstFocusRef}
            type="button"
            onClick={onCancel}
            className="inline-flex items-center rounded-md border border-border-subtle bg-surface px-3 py-1.5 text-sm font-semibold text-text-main hover:bg-surface-alt"
          >
            Cancelar
          </button>
        </div>
      </div>
    </div>
  );
}
