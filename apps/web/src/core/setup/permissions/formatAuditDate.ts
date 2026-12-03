/**
 * Deterministic-enough audit timestamps for Setup metadata.
 * Normalizes ICU narrow/non-breaking spaces so SSR (Node) and the
 * browser don't hydrate-mismatch on "a. m." vs "a.\u202Fm.".
 */
export function formatAuditDate(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d
    .toLocaleString('es-AR', { dateStyle: 'medium', timeStyle: 'short' })
    .replace(/[\u00A0\u202F\u2007\u2009]/g, ' ');
}
