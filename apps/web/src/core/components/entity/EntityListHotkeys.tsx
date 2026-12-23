'use client';

// ---------------------------------------------------------------------------
// EntityListHotkeys — Operate accelerators for the list surface.
//   n → open Nuevo (when permitted)
// «/» is the app's shortcut (components/ui/useSearchKey).
// Skips when focus is already in an editable field.
// ---------------------------------------------------------------------------

import { useEffect } from 'react';

function isTypingTarget(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  const tag = el.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  return el.isContentEditable;
}

export default function EntityListHotkeys(): null {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (isTypingTarget(e.target)) return;

      if (e.key === 'n' || e.key === 'N') {
        if (e.shiftKey) return;
        e.preventDefault();
        const create = document.querySelector<HTMLButtonElement>(
          '[data-testid="create-entity-button"]',
        );
        create?.click();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  return null;
}
