// ---------------------------------------------------------------------------
// looksLikeOrderReference.ts — value-shape heuristic for short reference codes.
//
// Used by the EntityList primary column to decide whether the displayed name
// should render in a monospace / small style. The rule is intentionally
// value-shaped (regex on the rendered string) rather than per-object so the
// REQ-GEN-009 architectural guard (no `if (objectKey === 'Order')` in the
// entity boundary) keeps passing.
//
// Examples:
//   `ORD-2026-042`         -> true
//   `PED-1999-001`         -> true
//   `INV-2030-9`           -> true
//   `aaaaaaaa-bbbb-cccc`   -> true (looks like a code, even if it is a UUID)
//   `ACME Corp`            -> false (contains a space)
//   `Widget`               -> false (no separator)
//   `Pedido aaaaaaaa`      -> false (contains a space)
//
// The helper is pure, side-effect-free, and safe to import from server and
// client components.
// ---------------------------------------------------------------------------

/** Max length we still consider a short reference code. */
const MAX_REFERENCE_LENGTH = 64;

/**
 * Match an uppercase-leading letter segment, followed by a separator
 * (`-` or `_`), followed by alphanumeric segments of length >= 1. The
 * case-insensitive flag means customer codes like `cust-001` also match.
 */
const ORDER_REFERENCE_REGEX =
  /^[A-Z]+[-_][0-9A-Z]{1,}(?:[-_][0-9A-Z]{1,})*$/i;

export function looksLikeOrderReference(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_REFERENCE_LENGTH) return false;
  return ORDER_REFERENCE_REGEX.test(trimmed);
}
