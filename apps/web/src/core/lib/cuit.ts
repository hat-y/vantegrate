/**
 * The check digit of a CUIT / CUIL, as the backend does it (`tax_id_fault` in
 * `arconte_validation.rs`): `backend/tests/fixtures/cuit_vectors.json` keeps both the same.
 */

export type CuitFault =
  | { fault: 'length'; digits: number }
  /** With these first ten digits no check digit is valid. */
  | { fault: 'noValidDigit' }
  | { fault: 'wrongDigit'; expected: number; printed: number };

const WEIGHTS = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2];

export function cuitFault(taxId: string): CuitFault | null {
  const digits = [...taxId.replace(/[^0-9]/g, '')].map(Number);
  if (digits.length !== 11) return { fault: 'length', digits: digits.length };
  const rest = 11 - (WEIGHTS.reduce((sum, weight, i) => sum + weight * digits[i], 0) % 11);
  if (rest === 10) return { fault: 'noValidDigit' };
  const expected = rest === 11 ? 0 : rest;
  return digits[10] === expected ? null : { fault: 'wrongDigit', expected, printed: digits[10] };
}

/** Why it is no CUIT, for the person; `null` when it can be one. */
export function cuitProblem(taxId: string): string | null {
  const found = cuitFault(taxId);
  if (!found) return null;
  if (found.fault === 'length') return `CUIT inválido: tiene ${found.digits} ${found.digits === 1 ? 'dígito' : 'dígitos'} y son 11.`;
  // Never which digit was expected: any of them can be the wrong one, and the last would be "corrected".
  return 'CUIT inválido: revisá los dígitos en la factura.';
}
