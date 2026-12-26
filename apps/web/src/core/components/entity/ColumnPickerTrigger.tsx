'use client';

// ---------------------------------------------------------------------------
// ColumnPickerTrigger.tsx — icon button that toggles the ColumnPicker popover
// (PR3b WU-5).
//
// The trigger is a Client component that owns the open/close state. The popover
// lives as a sibling in the parent layout. Focus returns to the trigger on
// close (a11y).
//
// PR3b layout fix: the trigger ref is forwarded to ColumnPicker so the panel
// can anchor via `position: fixed` and never overflow the card.
// ---------------------------------------------------------------------------

import React, { useRef, useState } from 'react';
import { Columns3 } from 'lucide-react';
import ColumnPicker from './ColumnPicker';
import type { FieldDefinition } from '@/core/types/customObjects';

export interface ColumnPickerTriggerProps {
  fields: FieldDefinition[];
  selectedColumns: string[];
  onToggle: (apiName: string) => void;
  maxColumns?: number;
}

export default function ColumnPickerTrigger({
  fields,
  selectedColumns,
  onToggle,
  maxColumns,
}: ColumnPickerTriggerProps): React.ReactElement {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  return (
    <div className="relative inline-block">
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label="Elegir columnas visibles"
        data-testid="column-picker-trigger"
        onClick={() => setOpen((prev) => !prev)}
        className="inline-flex h-11 sm:h-9 min-w-11 justify-center items-center gap-1.5 rounded-md border border-border-subtle bg-surface px-2.5 text-xs font-semibold text-text-main hover:border-primary/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
      >
        <Columns3 className="h-4 w-4 shrink-0" aria-hidden="true" />
        <span className="max-sm:hidden">Columnas</span>
      </button>
      {open ? (
        <ColumnPicker
          fields={fields}
          selectedColumns={selectedColumns}
          onToggle={(apiName) => {
            onToggle(apiName);
          }}
          maxColumns={maxColumns}
          onClose={() => {
            setOpen(false);
            // Return focus to the trigger.
            triggerRef.current?.focus();
          }}
          triggerRef={triggerRef}
        />
      ) : null}
    </div>
  );
}
