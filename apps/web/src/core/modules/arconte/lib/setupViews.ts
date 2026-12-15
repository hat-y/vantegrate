/**
 * The Arconte Setup views. Kept out of the client component so server pages can check a view
 * without calling into a `'use client'` module (Next forbids invoking client functions there).
 */
export const ARCONTE_SETUP_VIEWS = [
  'canales',
  'fiscal',
  'lectura',
  'alertas',
  'pantallas',
] as const;
export type ArconteSetupView = (typeof ARCONTE_SETUP_VIEWS)[number];

export function isArconteSetupView(id: string): id is ArconteSetupView {
  return (ARCONTE_SETUP_VIEWS as readonly string[]).includes(id);
}
