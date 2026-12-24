'use client';

import { useState } from 'react';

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
 *   - external `value` changes replace the local draft while rendering, so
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
  /** Accessible name when no `<label>` points at the field. */
  label?: string;
  onCommit: (next: number) => void;
}

export function QuantityInput({ id, value, disabled, label, onCommit }: QuantityInputProps) {
  const [draft, setDraft] = useState<string>(String(value));
  // Set between focus and blur: the parent's value must not stomp the edit in flight.
  const [editing, setEditing] = useState(false);
  // A new value from the parent replaces the draft while rendering (not in an effect).
  const [seen, setSeen] = useState(value);
  if (seen !== value) {
    setSeen(value);
    if (!editing) setDraft(String(value));
  }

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
      aria-label={label}
      type="number"
      min={0}
      step={1}
      value={draft}
      disabled={disabled}
      onChange={(e) => setDraft(e.target.value)}
      onFocus={() => {
        setEditing(true);
      }}
      onBlur={() => {
        setEditing(false);
        commit();
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          // Enter is an explicit commit; treat as blur for editing state.
          setEditing(false);
          commit();
        }
      }}
      className="h-11 w-full rounded-md border border-border-subtle bg-surface px-3 text-sm text-text-main sm:h-9"
    />
  );
}
