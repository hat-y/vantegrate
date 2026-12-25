'use client';

import { useState } from 'react';
import { quantityProblem } from './quantity';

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
 *   - On commit: empty string -> 0; a whole number is forwarded. Anything else
 *     («2.5», «2,5», «-3») stays as typed and is said, never converted.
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
  /** Hands over each whole number as it is typed, for a window that saves what is in it. */
  eager?: boolean;
  onCommit: (next: number) => void;
}

export function QuantityInput({ id, value, disabled, label, eager, onCommit }: QuantityInputProps) {
  const [draft, setDraft] = useState<string>(String(value));
  // Set between focus and blur: the parent's value must not stomp the edit in flight.
  const [editing, setEditing] = useState(false);
  // A new value from the parent replaces the draft while rendering (not in an effect).
  const [seen, setSeen] = useState(value);
  if (seen !== value) {
    setSeen(value);
    if (!editing) setDraft(String(value));
  }

  // An empty box and a zero are handed over: whoever holds the line says it starts at one.
  const problem = quantityProblem(draft, 0);

  function commit() {
    if (problem) return;
    const next = Number(draft);
    setDraft(String(next));
    onCommit(next);
  }

  return (
    <>
    <input
      data-testid={`quantity-input-${id}`}
      id={id}
      aria-label={label}
      type="text"
      inputMode="numeric"
      autoComplete="off"
      value={draft}
      disabled={disabled}
      aria-invalid={Boolean(problem) || undefined}
      data-problem={problem ?? undefined}
      onChange={(e) => {
        const text = e.target.value;
        setDraft(text);
        if (eager && text.trim() && !quantityProblem(text)) onCommit(Number(text));
      }}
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
    {problem ? (
      <span role="alert" className="block whitespace-normal text-left text-sm text-status-danger">
        {problem}
      </span>
    ) : null}
    </>
  );
}
