/**
 * «Nuevo pedido», «Nueva categoría»: the adjective agrees with the name of a standard object. The
 * gender of a name the platform did not give is not known, so its words are right for any.
 */

const GENDERS: Readonly<Record<string, 'm' | 'f'>> = {
  pedido: 'm',
  producto: 'm',
  cliente: 'm',
  documento: 'm',
  registro: 'm',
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

const capitalized = (text: string) => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;

export function removedOne(singular: string): string {
  const gender = genderOf(singular);
  if (!gender) return `Se eliminó ${singular}`;
  return `${capitalized(singular)} ${gender === 'f' ? 'eliminada' : 'eliminado'}`;
}

export function restoredOne(singular: string): string {
  const gender = genderOf(singular);
  if (!gender) return `Se restauró ${singular}`;
  return `${capitalized(singular)} ${gender === 'f' ? 'restaurada' : 'restaurado'}`;
}

/** The question before deleting: the bin is where it can be brought back from. */
export function deleteQuestion(singular: string): string {
  const gender = genderOf(singular);
  if (gender === 'f') return `¿Eliminar esta ${singular}? La vas a encontrar en la papelera.`;
  return `¿Eliminar este ${gender ? singular : 'registro'}? Lo vas a encontrar en la papelera.`;
}

/** The title of the page of a record that was deleted. */
export function inTheBin(singular: string): string {
  const gender = genderOf(singular);
  if (gender === 'f') return `Esta ${singular} está en la papelera`;
  return `Este ${gender ? singular : 'registro'} está en la papelera`;
}
