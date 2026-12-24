/** Units are counted whole: anything else is said, never turned into another number. */

/** The most the database counts. */
export const MAX_UNITS = 2147483647;

/** What is wrong with a typed quantity; null when nothing is, or nothing is written. */
export function quantityProblem(typed: string, least = 1): string | null {
  const text = typed.trim();
  if (!text) return null;
  if (!/^\d+$/.test(text)) return 'La cantidad va en unidades enteras.';
  if (Number(text) > MAX_UNITS) return 'La cantidad es demasiado grande.';
  if (Number(text) < least) return 'La cantidad va de 1 en adelante.';
  return null;
}
