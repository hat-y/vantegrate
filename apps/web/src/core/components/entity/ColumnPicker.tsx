'use client';

// ---------------------------------------------------------------------------
// ColumnPicker.tsx — Client popover for toggling column visibility (PR3b WU-5).
//
// Behavior (design #748 §7 + D5):
//   • Custom inline popover; no Radix / no portal.
//   • Renders a list of all fields (sorted by displayOrder) as checkboxes.
//   • Name is always checked and disabled (REQ-FE-COL-005).
//   • `atMax` (count >= MAX, default 50) disables remaining unselected.
//   • Live counter: "X de MAX seleccionadas" (REQ-FE-COL-004).
//   • Escape closes; outside-click closes; focus management is the trigger's
//     responsibility (see ColumnPickerTrigger).
//
// PR3b layout fix: the panel uses `position: fixed` anchored to the
// trigger's bounding rect. The previous `position: absolute` clipping
// showed up when the trigger was at the right edge of the card — the
// 288px-wide picker would be cut off. Recomputed on scroll/resize so
// the panel stays anchored and never escapes the viewport.
//
// REQ-FE-COL-001..005.
// REQ-GEN-009: no per-object branching.
// ---------------------------------------------------------------------------

import React, { useEffect, useRef, useState, useLayoutEffect } from 'react';
import { createPortal } from 'react-dom';
import type { RefObject } from 'react';
import { Check } from 'lucide-react';
import type { FieldDefinition } from '@/core/types/customObjects';
import { displayFieldLabel } from '@/core/lib/registry/entityLabels';

export interface ColumnPickerProps {
  /** All available fields; sorted by displayOrder. */
  fields: FieldDefinition[];
  /** Currently visible columns (CSV-parsed). */
  selectedColumns: string[];
  /** Toggle a single column by apiName. Called when the user flips a checkbox. */
  onToggle: (apiName: string) => void;
  /** Maximum number of selectable columns. Defaults to 50 (PR1 cap). */
  maxColumns?: number;
  /** Called when the popover should close (Escape, outside click). */
  onClose: () => void;
  /** Ref to the trigger element so the panel can anchor to it. */
  triggerRef: RefObject<HTMLButtonElement | null>;
}

const NAME_API = 'Name';
const PANEL_WIDTH = 288; // w-72
const PANEL_GAP = 8; // mt-2
const VIEWPORT_EDGE = 8;

interface PanelPosition {
  top: number;
  left: number;
}

export default function ColumnPicker({
  fields,
  selectedColumns,
  onToggle,
  maxColumns = 50,
  onClose,
  triggerRef,
}: ColumnPickerProps): React.ReactElement {
  const ref = useRef<HTMLDivElement | null>(null);
  const firstCheckboxRef = useRef<HTMLInputElement | null>(null);
  const [position, setPosition] = useState<PanelPosition>({ top: 0, left: 0 });

  const recomputePosition = (): void => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    // Align right edge of the panel with the right edge of the trigger by
    // default — matches the previous `right-0` semantics.
    let left = rect.right - PANEL_WIDTH;
    // If the panel would overflow the left edge, snap it to the viewport edge.
    if (left < VIEWPORT_EDGE) left = VIEWPORT_EDGE;
    // If it would overflow the right edge, snap to the right edge.
    if (left + PANEL_WIDTH > window.innerWidth - VIEWPORT_EDGE) {
      left = window.innerWidth - PANEL_WIDTH - VIEWPORT_EDGE;
    }
    setPosition({ top: rect.bottom + PANEL_GAP, left });
  };

  useLayoutEffect(() => {
    recomputePosition();
  }, []);

  // Outside-click: any mousedown outside the popover container closes it.
  useEffect(() => {
    function handleMouseDown(e: MouseEvent) {
      const target = e.target as Node | null;
      if (!target) return;
      if (ref.current?.contains(target)) return;
      if (triggerRef.current?.contains(target)) return;
      onClose();
    }
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose();
    }
    function handleScrollOrResize() {
      recomputePosition();
    }
    document.addEventListener('mousedown', handleMouseDown);
    document.addEventListener('keydown', handleKeyDown);
    window.addEventListener('scroll', handleScrollOrResize, true);
    window.addEventListener('resize', handleScrollOrResize);
    return () => {
      document.removeEventListener('mousedown', handleMouseDown);
      document.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('scroll', handleScrollOrResize, true);
      window.removeEventListener('resize', handleScrollOrResize);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onClose]);

  // Auto-focus first checkbox on mount.
  useEffect(() => {
    firstCheckboxRef.current?.focus();
  }, []);

  // Sort by displayOrder so the popover reads predictably across objects.
  const sorted = [...fields].sort((a, b) => a.displayOrder - b.displayOrder);
  const selectedSet = new Set(selectedColumns);
  const count = selectedColumns.length;
  const atMax = count >= maxColumns;

  const picker = (
    <div
      ref={ref}
      role="dialog"
      aria-label="Columnas visibles"
      data-testid="column-picker"
      style={{
        position: 'fixed',
        top: position.top,
        left: position.left,
        width: PANEL_WIDTH,
        zIndex: 9999,
      }}
      className="max-h-96 overflow-y-auto rounded-md border border-border-subtle bg-surface shadow-card p-2"
    >
      <header className="px-2 py-1 text-xs font-medium uppercase tracking-wide text-text-muted">
        {count} de {maxColumns} seleccionadas
      </header>
      <ul role="listbox" aria-multiselectable className="mt-1">
        {sorted.map((f, idx) => {
          const isName = f.apiName === NAME_API;
          const checked = isName || selectedSet.has(f.apiName);
          const disabled = isName || (atMax && !checked);
          return (
            <li key={f.id}>
              <label
                className={[
                  'flex items-center gap-2 px-2 py-1.5 text-sm rounded',
                  disabled ? 'cursor-not-allowed text-text-muted' : 'cursor-pointer text-text-main hover:bg-surface-alt',
                ].join(' ')}
              >
                <input
                  ref={idx === 0 ? firstCheckboxRef : undefined}
                  type="checkbox"
                  checked={checked}
                  disabled={disabled}
                  aria-disabled={disabled || undefined}
                  data-testid={`column-toggle-${f.apiName}`}
                  onChange={() => {
                    if (disabled) return;
                    onToggle(f.apiName);
                  }}
                  className="h-4 w-4 rounded border-border-subtle text-primary focus:ring-primary/40"
                />
                <span className="flex-1 truncate">{displayFieldLabel(f)}</span>
                {isName ? (
                  <Check
                    className="h-3.5 w-3.5 text-text-subtle"
                    aria-hidden="true"
                  />
                ) : null}
              </label>
            </li>
          );
        })}
      </ul>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(picker, document.body) : picker;
}
