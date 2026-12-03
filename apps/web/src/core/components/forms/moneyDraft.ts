// ---------------------------------------------------------------------------
// Major-currency draft ↔ integer cents. Typing stays a string; cents commit
// only when the draft is a complete number (blur also coerces "12.").
// ---------------------------------------------------------------------------

export function formatMajorFromCents(cents: number): string {
  if (!Number.isFinite(cents)) return '';
  if (cents % 100 === 0) return String(cents / 100);
  return (cents / 100).toFixed(2);
}

/** Digits + optional one decimal separator + up to 2 fraction digits. */
export function isMoneyDraft(raw: string): boolean {
  return /^\d*([.,]\d{0,2})?$/.test(raw.trim());
}

/**
 * `undefined` = empty, `null` = incomplete (e.g. "12."), number = cents.
 */
export function parseMoneyDraftToCents(raw: string): number | undefined | null {
  const t = raw.trim();
  if (t === '') return undefined;
  if (!isMoneyDraft(t) || t === '.' || t === ',') return null;
  if (/[.,]$/.test(t)) return null;
  const n = Number(t.replace(',', '.'));
  if (!Number.isFinite(n)) return null;
  return Math.round(n * 100);
}

/** Blur: treat trailing separator as a whole number ("12." → 1200). */
export function coerceMoneyDraftToCents(raw: string): number | undefined {
  const parsed = parseMoneyDraftToCents(raw);
  if (parsed !== null) return parsed;
  const t = raw.trim().replace(',', '.').replace(/\.$/, '');
  if (t === '' || !/^\d+(\.\d{0,2})?$/.test(t)) return undefined;
  const n = Number(t);
  return Number.isFinite(n) ? Math.round(n * 100) : undefined;
}
