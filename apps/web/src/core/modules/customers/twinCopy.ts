const WHAT: Readonly<Record<string, string>> = {
  email: 'correo',
  phone: 'teléfono',
  identificacion: 'número de identificación',
};

const LIST = new Intl.ListFormat('es-AR', { type: 'conjunction' });

/** «mismo correo y teléfono». */
export function sharedWith(matches: readonly string[]): string {
  return `mismo ${LIST.format(matches.map((m) => WHAT[m] ?? 'dato'))}`;
}
