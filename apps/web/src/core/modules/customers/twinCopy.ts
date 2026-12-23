const WHAT: Readonly<Record<string, string>> = {
  email: 'correo',
  phone: 'teléfono',
  identificacion: 'número de identificación',
};

const LIST = new Intl.ListFormat('es-AR', { type: 'conjunction' });

/** «mismo correo (a@b.com) y teléfono (341 555-0000)». */
export function sharedWith(matches: readonly string[], values: readonly string[]): string {
  const parts = matches.map((m, i) => `${WHAT[m] ?? 'dato'}${values[i] ? ` (${values[i]})` : ''}`);
  return `mismo ${LIST.format(parts)}`;
}
