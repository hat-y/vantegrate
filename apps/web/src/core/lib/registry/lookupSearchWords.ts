/**
 * What people know a referenced record by besides its name. The search of the lists looks at every
 * text field the person may read, so the server is asked whatever the size of the catalogue, and
 * the box names only what this person may read.
 */

import { fieldCapabilitiesFromGrants } from '@/core/lib/permissions/fieldCapabilitiesFromGrants';

const KNOWN_BY: Readonly<Record<string, ReadonlyArray<readonly [string, string]>>> = {
  Customer: [
    ['phone', 'teléfono'],
    ['email', 'correo'],
  ],
  Product: [['sku', 'SKU']],
};

export const searchesServer = (target: string | null): boolean => Boolean(target && KNOWN_BY[target]);

/** «nombre, teléfono o correo»: undefined for an object known by its name only. */
export function searchedBy(target: string | null, grants: readonly string[] | undefined): string | undefined {
  const known = target ? KNOWN_BY[target] : undefined;
  if (!known || !target) return undefined;
  const words = [
    'nombre',
    ...known
      .filter(([field]) => !grants || fieldCapabilitiesFromGrants(target, field, grants).canRead)
      .map(([, word]) => word),
  ];
  return words.length < 2 ? words[0] : `${words.slice(0, -1).join(', ')} o ${words[words.length - 1]}`;
}
