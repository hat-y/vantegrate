/** «Nuevo pedido», «Nueva categoría»: the adjective agrees with the object's name. */

const FEMININE = /(a|ción|sión|dad|tad|tud|umbre)$/i;
const MASCULINE = /^(día|mapa|problema|sistema|programa|idioma|tema)$/i;

export function isFeminine(singular: string): boolean {
  const head = singular.trim().split(/\s+/)[0] ?? '';
  return FEMININE.test(head) && !MASCULINE.test(head);
}

export const newOne = (singular: string) => `${isFeminine(singular) ? 'Nueva' : 'Nuevo'} ${singular}`;

export const createdOne = (singular: string) =>
  `${singular.charAt(0).toUpperCase()}${singular.slice(1)} ${isFeminine(singular) ? 'creada' : 'creado'}`;
