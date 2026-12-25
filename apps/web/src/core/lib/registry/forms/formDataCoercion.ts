// ---------------------------------------------------------------------------
// formDataCoercion.ts — pure FormData value coercion by FieldDefinition.kind.
//
// Lives outside the `'use server'` boundary so it can be exported as a regular
// synchronous helper. Next.js 16 requires every export of a `'use server'`
// file to be an async function (so the runtime can register it as a server
// action); sync helpers that are not server actions must live in a non-
// `'use server'` module and be imported into the action.
//
// Dispatch table:
//  - text       -> string passthrough.
//  - number     -> empty or blank -> null; else Number(value). NaN guard: if Number.isNaN, return null
//                  so the backend (Zod) can reject with a clear message.
//  - date       -> string passthrough; empty string -> null.
//  - boolean    -> 'true' -> true, 'false' -> false; anything else -> null.
//  - picklist   -> string passthrough; empty string -> null.
//  - lookup     -> string passthrough (id is a string); empty string -> null.
//  - unknown    -> the legacy safe coercion: 'true'/'false' -> boolean,
//                  anything else as a string. Stops a new kind from silently
//                  changing how forms behave before its handler lands here.
// ---------------------------------------------------------------------------

import type { FieldKind } from '@/core/types/customObjects';

export function valueFromFormData(
  value: FormDataEntryValue,
  kind?: FieldKind,
): unknown {
  // Common path: file inputs arrive as File; we keep them as-is. The dispatch
  // below only fires for string entries.
  if (typeof value !== 'string') return value;

  switch (kind) {
    case 'number': {
      // `Number('')` is 0: nothing written is no number.
      if (value.trim() === '') return null;
      const n = Number(value);
      return Number.isNaN(n) ? null : n;
    }
    case 'date':
      return value === '' ? null : value;
    case 'boolean':
      if (value === 'true') return true;
      if (value === 'false') return false;
      return null;
    case 'picklist':
      return value === '' ? null : value;
    case 'lookup':
      return value === '' ? null : value;
    case 'array': {
      if (value === '') return [];
      try {
        const parsed: unknown = JSON.parse(value);
        if (Array.isArray(parsed)) {
          return parsed.map((item) => String(item));
        }
      } catch {
        // Fall through to the single-item representation for legacy values.
      }
      return [value];
    }
    case 'text':
      return value;
    case undefined:
    default: {
      // Defensive fallback. When the caller does not pass `kind` (e.g. a legacy
      // call site or a form that predates the metadata contract) or when a
      // new FieldKind is added before this helper is taught about it, we apply
      // the legacy safe coercion: 'true'/'false' to boolean, anything else as
      // a string. This keeps pre-existing boolean tests green and stops a new
      // kind from silently changing how forms behave before its handler lands
      // here.
      if (value === 'true') return true;
      if (value === 'false') return false;
      return value;
    }
  }
}
