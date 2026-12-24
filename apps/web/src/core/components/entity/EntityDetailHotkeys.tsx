'use client';

// ---------------------------------------------------------------------------
// EntityDetailHotkeys — E, with Shift or without it, opens primary Editar when permitted.
// ---------------------------------------------------------------------------

import { useEffect } from 'react';

function isTypingTarget(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  const tag = el.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  return el.isContentEditable;
}

export default function EntityDetailHotkeys(): null {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (isTypingTarget(e.target)) return;
      if (e.key !== 'e' && e.key !== 'E') return;
      e.preventDefault();
      document
        .querySelector<HTMLButtonElement>('[data-testid="entity-detail-edit"]')
        ?.click();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  return null;
}
