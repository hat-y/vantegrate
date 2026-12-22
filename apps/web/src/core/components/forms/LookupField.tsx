'use client';

// ---------------------------------------------------------------------------
// LookupField.tsx — client widget for `kind: 'lookup'` fields.
//
// Slice 3 of feat/entity-form-prod-readiness. EntityForm usually passes a
// server-hydrated option list. When the parent modal omits it (related-list
// create, Pedido line editor), this widget loads the target object's records
// so every generic combobox behaves the same.
//
// Why a wrapper around ModelCombobox:
//   ModelCombobox is the only in-house combobox with
//   proper ARIA semantics. It lives under forms/ and is wrapped here
//   so the lookup-specific concerns (label-to-id mapping, target lookup,
//   dev-warning fallback) live in their own file. The wrapper never
//   modifies ModelCombobox's behaviour; it only translates inputs and
//   outputs.
//
// Target resolution:
//   - Prefer field.config.targetObjectKey when set.
//   - Else fall back to the Id-suffix heuristic (e.g. customerId -> related apiName).
//   - Else render the UnsupportedFieldBadge with a developer warning.
//   The same rule lives in src/custom/lib/lookupTarget.ts and is shared
//   with EntityScreen (server-side hydration).
// ---------------------------------------------------------------------------

import { useMemo } from 'react';
import ModelCombobox from '@/core/components/forms/ModelCombobox';
import { resolveLookupTarget } from '@/core/lib/registry/lookupTarget';
import { LOOKUP_FAILED } from '@/core/lib/registry/lookupNames';
import { useLookupOptionsQuery } from './useLookupOptions';
import type { FieldDefinition } from '@/core/types/customObjects';

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

export interface LookupFieldProps {
  field: FieldDefinition;
  value: unknown;
  onChange: (next: string) => void;
  error?: string;
  /** Server-hydrated catalogue. Empty/omitted → fetch the lookup target. */
  options?: Array<{ value: string; label: string }>;
}

// ---------------------------------------------------------------------------
// Unsupported-field badge — dev-facing message passed in by the caller.
// ---------------------------------------------------------------------------

function UnsupportedFieldBadge({ message }: { message: string }) {
  return (
    <span
      data-testid="unsupported-field"
      className="inline-block bg-surface-alt border border-border-subtle rounded px-3 py-2 text-sm text-text-muted italic"
      aria-readonly="true"
    >
      {message}
    </span>
  );
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export default function LookupField({
  field,
  value,
  onChange,
  error,
  options,
}: LookupFieldProps) {
  const target = resolveLookupTarget(field);
  const currentId = typeof value === 'string' ? value : '';
  const { options: resolvedOptions, failed, retry } = useLookupOptionsQuery(target, options);

  // Map id -> label so the input can show the resolved label, not the
  // raw id. ModelCombobox's input is text-bound; we want the user to
  // see something meaningful.
  const labelByValue = useMemo(() => {
    const map = new Map<string, string>();
    for (const opt of resolvedOptions) {
      map.set(opt.value, opt.label);
    }
    return map;
  }, [resolvedOptions]);

  const labelByLabel = useMemo(() => {
    const map = new Map<string, string>();
    for (const opt of resolvedOptions) {
      map.set(opt.label, opt.value);
    }
    return map;
  }, [resolvedOptions]);

  const labels = useMemo(
    () => resolvedOptions.map((o) => o.label),
    [resolvedOptions],
  );

  // The value the combobox shows in its input. A reference outside the catalogue keeps its id in
  // the form but never shows it.
  const displayValue = labelByValue.get(currentId) ?? (currentId ? LOOKUP_FAILED : '');

  if (!target) {
    // Dev-facing warning: the field carries no target objectKey and no
    // Id-suffix heuristic applies. Render the badge with the explicit
    // message that names the missing config key, so the next developer
    // who sees this knows exactly what to fix.
    return (
      <div className="space-y-1">
        <UnsupportedFieldBadge message="Falta targetObjectKey u objectApiName en field.config" />
        <input
          type="hidden"
          name={field.apiName}
          value={currentId}
          readOnly
        />
        {error ? (
          <p
            id={`field-error-${field.apiName}`}
            role="alert"
            className="text-xs text-status-danger"
          >
            {error}
          </p>
        ) : null}
      </div>
    );
  }

  return (
    <div className="space-y-1">
      <ModelCombobox
        value={displayValue}
        options={labels}
        allowFreeEntry={false}
        onChange={(nextLabel) => {
          // Selection-only: commit a catalogue label → id. Clear when the
          // user empties the input. Never invent a new related record.
          if (nextLabel.trim().length === 0) {
            onChange('');
            return;
          }
          const matchedId = labelByLabel.get(nextLabel);
          if (matchedId) {
            onChange(matchedId);
            return;
          }
          // Ignore free-typed strings that are not in the option list.
        }}
        placeholder="Buscar…"
      />
      {failed ? (
        <p role="alert" className="text-xs text-status-danger">
          No se pudieron cargar las opciones.{' '}
          <button type="button" onClick={retry} className="font-semibold underline">
            Reintentar
          </button>
        </p>
      ) : null}
      {error ? (
        <p
          id={`field-error-${field.apiName}`}
          role="alert"
          className="text-xs text-status-danger"
        >
          {error}
        </p>
      ) : null}
    </div>
  );
}
