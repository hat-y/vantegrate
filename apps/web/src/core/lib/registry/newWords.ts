/**
 * «Nuevo pedido», «Nueva categoría»: the adjective agrees with the name of a standard object. The
 * gender of a name the platform did not give is not known, so its words are right for any.
 */

const GENDERS: Readonly<Record<string, 'm' | 'f'>> = {
  pedido: 'm',
  producto: 'm',
  cliente: 'm',
  documento: 'm',
  categoría: 'f',
};

const genderOf = (singular: string) => GENDERS[singular.trim().split(/\s+/)[0]?.toLocaleLowerCase('es') ?? ''];

export const isFeminine = (singular: string): boolean => genderOf(singular) === 'f';

export function newOne(singular: string): string {
  const gender = genderOf(singular);
  return gender ? `${gender === 'f' ? 'Nueva' : 'Nuevo'} ${singular}` : `Crear ${singular}`;
}

export function createdOne(singular: string): string {
  const gender = genderOf(singular);
  if (!gender) return `Se creó ${singular}`;
  return `${singular.charAt(0).toUpperCase()}${singular.slice(1)} ${gender === 'f' ? 'creada' : 'creado'}`;
}
