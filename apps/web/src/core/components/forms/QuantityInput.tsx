'use client';

import { useEffect, useRef, useState } from 'react';

/**
 * Shared controlled number input for the Pedido qty field.
 *
 * Extracted from `OrderLineItemsEditor` (editor) and reused by
 * `OrderItemCreateButton` (modal "Agregar producto") so both surfaces
 * share the same UX: local draft state lets the user clear the field
 * without snapping back to a sentinel value mid-keystroke.
 *
 * Behaviour:
 *   - Local state is a string so the user can erase the value entirely.
 *   - `onChange` only updates local state; the parent stays untouched
 *     until the user commits (blur or Enter).
 *   - `useEffect` mirrors external `value` changes back into local state so
 *     programmatic resets (submit, clear-form, validation) are reflected,
 *     BUT only when the user is NOT in the middle of editing. While the
 *     user is editing (between focus and blur), the parent re-render is
 *     ignored to avoid stomp-ing the in-flight edit.
 *   - On commit: empty string -> 0; otherwise parse + Math.trunc(); negatives
 *     or NaN -> 0. The committed integer is forwarded to the parent.
 *
 * Consumers (Pedido product lines):
 *   - OrderLineItemsEditor: edit existing line.qty (parent keeps the value)
 *   - OrderItemCreateButton: create new line.qty (local state in parent)
 */
export interface QuantityInputProps {
  id: string;
  value: number;
  disabled?: boolean;
  onCommit: (next: number) => void;
}

export function QuantityInput({ id, value, disabled, onCommit }: QuantityInputProps) {
  const [draft, setDraft] = useState<string>(String(value));
  // Set to true between focus and blur. While editing, the parent's value
  // prop is ignored on re-render to avoid stomp-ing the in-flight edit.
  const isEditingRef = useRef(false);

  // Sync external value changes back into local draft, but only when the
  // user is NOT editing. Programmatic resets (e.g. after submit) still work
  // because the parent typically re-renders after commit, when isEditing
  // is false again.
  useEffect(() => {
    if (isEditingRef.current) return;
    setDraft(String(value));
  }, [value]);

  function commit() {
    const parsed = draft === '' ? 0 : Number(draft);
    const next = Number.isFinite(parsed) && parsed >= 0 ? Math.trunc(parsed) : 0;
    setDraft(String(next));
    onCommit(next);
  }

  return (
    <input
      data-testid={`quantity-input-${id}`}
      id={id}
      type="number"
      min={0}
      step={1}
      value={draft}
      disabled={disabled}
      onChange={(e) => setDraft(e.target.value)}
      onFocus={() => {
        isEditingRef.current = true;
      }}
      onBlur={() => {
        isEditingRef.current = false;
        commit();
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          // Enter is an explicit commit; treat as blur for editing state.
          isEditingRef.current = false;
          commit();
        }
      }}
      className="w-full rounded-md border border-border-subtle bg-surface px-3 py-2 text-sm text-text-main"
    />
  );
}
