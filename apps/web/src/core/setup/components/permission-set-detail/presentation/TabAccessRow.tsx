'use client';

import React from 'react';
import { GRID_ROW, PillSwitch } from './AppGrid';

/**
 * A tab of an app as one grid row: its name, then «Puede abrirla» and «La ve en su menú» in the
 * columns the block header names. `children` (notes, its actions) go under the row.
 */
export function TabAccessRow({
  label,
  available,
  visible,
  onAvailable,
  onVisible,
  children,
}: {
  id?: string;
  label: string;
  available: boolean;
  visible: boolean;
  onAvailable: (next: boolean) => void;
  onVisible: (next: boolean) => void;
  children?: React.ReactNode;
}) {
  return (
    <div role="group" aria-label={label} className="border-t border-border-subtle py-3 first:border-t-0">
      <div className={`${GRID_ROW} min-h-11 px-3`}>
        <h3 className="min-w-0 text-base font-semibold text-text-main">{label}</h3>
        <div className="flex justify-center">
          <PillSwitch label="Puede abrirla" checked={available} onChange={onAvailable} />
        </div>
        <div className="flex justify-center">
          <PillSwitch label="La ve en su menú" checked={visible} disabled={!available} onChange={onVisible} />
        </div>
      </div>
      {children}
    </div>
  );
}
