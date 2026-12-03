'use client';

import { useEffect } from 'react';
import { useTabs } from '@/core/tabs/useTabs';
import { ringSize } from '@/core/tabs/reopenRing';

export function ReopenShortcut() {
  const { reopenLastClosed } = useTabs();

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.repeat) return;
      if (e.key.toLowerCase() !== 't') return;
      if (!e.shiftKey) return;
      if (!(e.metaKey || e.ctrlKey)) return;
      if (e.altKey) return;

      const t = e.target as HTMLElement | null;
      if (t) {
        const tag = t.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
        if ((t as HTMLElement).isContentEditable) return;
      }

      const before = ringSize();
      reopenLastClosed();
      if (before > 0) e.preventDefault();
    }

    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [reopenLastClosed]);

  return null;
}
