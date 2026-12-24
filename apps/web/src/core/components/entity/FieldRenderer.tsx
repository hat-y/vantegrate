// ---------------------------------------------------------------------------
// FieldRenderer.tsx — metadata-driven field dispatcher.
//
// Given a FieldDefinition and a mode, renders FieldView (view) or FieldWidget
// (edit/create). Owns the compile-time switch(field.kind) with assertNever
// default (REQ-GEN-008a). Never branches on objectKey.
//
// Server Component — pure dispatcher with no client state. Async dispatchers
// stream progressively per Next.js streaming.md. If a future need emerges,
// promote to Client and reroute through FieldView / FieldWidget directly.
//
// Lookup rendering in edit/create mode is delegated to the LookupField
// client widget (slice 3 of feat/entity-form-prod-readiness). The option
// list is hydrated server-side by EntityScreen and passed in via
// lookupOptions, keyed by field.apiName.
//
// Architectural guard: this file MUST NOT contain per-object identifiers
// (the concrete set lives in entityFormArchitecturalGuard.test.ts). The
// regression test enforces this at source level.
// ---------------------------------------------------------------------------

import React from 'react';
import type { FieldDefinition } from '@/core/types/customObjects';
import FieldView from './FieldView';
import FieldWidget from '@/core/components/forms/FieldWidget';
import LookupField from '@/core/components/forms/LookupField';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** Record-surface mode — matches EntityFormMode. */
export type FieldRendererMode = 'view' | 'edit' | 'create';

export interface LookupOption {
  value: string;
  label: string;
}

export interface FieldRendererProps {
  field: FieldDefinition;
  value: unknown;
  mode: FieldRendererMode;
  onChange?: (next: unknown) => void;
  error?: string;
  /**
   * Server-hydrated option list for `kind: 'lookup'` fields, keyed by
   * field.apiName. EntityScreen populates this once per page render.
   */
  lookupOptions?: Record<string, LookupOption[]>;
  /** The record chosen in a lookup, which may not be in `lookupOptions` (server search). */
  onPick?: (option: LookupOption) => void;
}

// ---------------------------------------------------------------------------
// assertNever — compile-time exhaustiveness guard (REQ-GEN-008a)
// ---------------------------------------------------------------------------

function assertNever(value: never): never {
  throw new Error(`FieldRenderer: unexpected field kind ${(value as { kind?: string }).kind}`);
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export default function FieldRenderer({
  field,
  value,
  mode,
  onChange,
  error,
  lookupOptions,
  onPick,
}: FieldRendererProps) {
  // View mode — always uses the read-only FieldView sibling.
  if (mode === 'view') {
    return (
      <FieldView
        field={field}
        value={value}
        lookupOptions={lookupOptions}
      />
    );
  }

  // Edit / create mode — dispatches to FieldWidget or LookupField.
  if (mode === 'edit' || mode === 'create') {
    if (typeof onChange !== 'function') {
      throw new Error(
        `FieldRenderer(mode=${mode}) requires onChange callback`,
      );
    }

    // Stale metadata may still report kind=text for FK fields; when the
    // page hydrated options for this apiName, always use the combobox.
    const useLookup =
      field.kind === 'lookup' || lookupOptions?.[field.apiName] != null;

    if (useLookup) {
      return (
        <LookupField
          field={field}
          value={value}
          onChange={(next) => onChange(next)}
          onPick={onPick}
          error={error}
          options={lookupOptions?.[field.apiName] ?? []}
          inputId={`field-${field.apiName}`}
        />
      );
    }

    switch (field.kind) {
      case 'text':
      case 'number':
      case 'date':
      case 'boolean':
      case 'picklist':
      case 'array':
          case 'image':
          case 'link':
        return (
          <FieldWidget
            field={field}
            value={value}
            onChange={onChange}
            error={error}
            inputId={`field-${field.apiName}`}
          />
        );

      case 'lookup':
        // Unreachable — useLookup covers kind=lookup above.
        return (
          <LookupField
            field={field}
            value={value}
            onChange={(next) => onChange(next)}
            error={error}
            options={lookupOptions?.[field.apiName] ?? []}
          />
        );

      default:
        // REQ-GEN-008a: new FieldKind added → tsc fails here.
        return assertNever(field.kind);
    }
  }

  // Unknown mode — should never reach here; type system guards it.
  throw new Error(`FieldRenderer: unknown mode ${mode}`);
}

