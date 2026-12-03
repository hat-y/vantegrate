// ---------------------------------------------------------------------------
// src/custom/lib/recordDisplayLabel.ts
//
// Slice 4 of feat/entity-form-prod-readiness. Pure helper that picks a
// human-readable label for a RecordEnvelope, used by the post-create /
// post-edit success banner.
//
// Priority (case-insensitive key match, first non-empty string wins):
//   name -> label -> title -> displayName -> nombre -> titulo
// Falls back to the record id when no key matches or every match is empty.
//
// Pure: no I/O, no React. Safe to import from server components (EntityScreen)
// and from tests.
//
// Slice scope: this module owns the priority list. The slice explicitly
// avoids pulling in a new i18n framework — Spanish keys are part of the
// priority list because real schemas already use them.
// ---------------------------------------------------------------------------

import type { RecordEnvelope } from '@/custom/types/customObjects';

/**
 * Ordered list of field apiNames to try when deriving a display label.
 * Lower-cased once; comparison is done case-insensitively against each
 * data key so schemas with `Name` / `name` / `NAME` all match.
 */
const LABEL_KEYS = [
  'name',
  'orderNumber',
  'label',
  'title',
  'displayName',
  'nombre',
  'titulo',
] as const;

/**
 * Pick a human label for a record. Tries the first non-empty value from a
 * known set of label keys (case-insensitive); falls back to the record id.
 *
 * The returned string is trimmed of leading/trailing whitespace when the
 * matched value is a string. Non-string values (numbers, booleans) are
 * coerced via String() so the banner always has something to render.
 */
export function recordDisplayLabel(record: RecordEnvelope): string {
  const data = record.data ?? {};
  for (const target of LABEL_KEYS) {
    const targetLower = target.toLowerCase();
    for (const key of Object.keys(data)) {
      if (key.toLowerCase() !== targetLower) continue;
      const raw = data[key];
      if (raw == null) continue;
      if (typeof raw === 'string') {
        const trimmed = raw.trim();
        if (trimmed.length > 0) return trimmed;
        continue;
      }
      // Non-string scalar (number/boolean): coerce so the banner always
      // has a non-empty label when the field is populated.
      return String(raw);
    }
  }
  return record.id;
}