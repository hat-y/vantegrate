// ---------------------------------------------------------------------------
// fieldDefaults.ts — explicit typed defaults for FieldDefinition kinds
//
// Used by EntityForm to populate initial values for required fields before
// handing them to FieldWidget. Design §9.1; REQ-GEN-008b.
//
// Rules:
//  1. Prefer field.defaultValue when truthy (not null / undefined / '').
//  2. Else if required: true, return a sensible typed default per kind.
//  3. Else return null.
//
// Closed set: text, number, date, boolean, picklist, lookup.
// New kinds added to FieldKind cause a TypeScript error here until a default
// is explicitly chosen (exhaustive switch + assertNever).
// ---------------------------------------------------------------------------

import type { FieldDefinition } from '@/core/types/customObjects';

/**
 * Return a sensible initial value for a FieldDefinition.
 * Never returns undefined — callers can rely on the result being a concrete
 * value or null.
 */
export function defaultValueFor(field: FieldDefinition): unknown {
  // 1. Honour the field's own defaultValue when it is a real value.
  if (field.defaultValue != null && field.defaultValue !== '') {
    return field.defaultValue;
  }

  // 2. Required + missing defaultValue → typed empty.
  if (field.required) {
    switch (field.kind) {
      case 'text':
        return '';
      case 'number':
        // Nothing is typed for the person: it starts empty and is asked.
        return null;
      case 'date':
        return null;
      case 'boolean':
        return false;
      case 'picklist':
        return null;
      case 'lookup':
        return null;
      case 'array':
        return [];
          case 'image':
            return '';
          case 'link':
            return '';
      default: {
        // Exhaustiveness guard — a new FieldKind added to the type without a
        // corresponding case here will fail tsc --noEmit.
        const _exhaustive: never = field.kind;
        throw new Error(`defaultValueFor: unsupported field kind ${_exhaustive}`);
      }
    }
  }

  // 3. Not required — no opinion.
  return null;
}
