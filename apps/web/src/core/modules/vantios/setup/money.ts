/**
 * Money of the Setup screens: always whole cents (AGENTS.md rule 4), never a float. The text the
 * person types and sees is es-AR: `.` groups thousands and `,` starts the decimals.
 */

/** `"1.500,5"` → `150050`; `null` when the text is not a plain es-AR amount. Integer math only. */
export function parseCents(input: string): number | null {
  const text = input.trim();
  if (!/^(\d{1,3}(\.\d{3})+|\d+)(,\d{1,2})?$/.test(text)) return null;
  const [whole, fraction = ''] = text.split(',');
  const cents = Number(whole.replace(/\./g, '')) * 100 + Number(`${fraction}00`.slice(0, 2));
  return Number.isSafeInteger(cents) ? cents : null;
}

/** `150050` → `"1.500,50"`. */
export function formatCents(cents: number): string {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  const whole = String(Math.floor(abs / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  const frac = String(abs % 100).padStart(2, '0');
  return `${sign}${whole},${frac}`;
}

/** `4120` → `"US$ 41,20"`. */
export function formatUsd(cents: number): string {
  return `US$ ${formatCents(cents)}`;
}
