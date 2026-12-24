'use client';

/** The pager's buttons: a step that runs out leaves the focus on the current page. */

import type { ReactNode } from 'react';
import { useKeptFocus } from '@/core/hooks/useKeptFocus';

export default function PagerFocus({ className, children }: { className: string; children: ReactNode }) {
  const [root, keep] = useKeptFocus<HTMLDivElement>();
  return (
    <div
      ref={root}
      className={className}
      onClick={(event) => {
        const link = (event.target as Element).closest('a');
        if (link) keep(link, (pager) => pager.querySelector('[aria-current="page"]') ?? pager.querySelector('a'));
      }}
    >
      {children}
    </div>
  );
}
