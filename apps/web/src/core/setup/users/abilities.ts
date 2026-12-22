import { buildAbilities, reachedNames, type Abilities } from '../components/abilities/model';
import { norm } from '../components/permission-set-detail/model';
import type { CatalogContext } from '../components/permission-set-groups/grantPhrase';
import { appsOfGrants } from '../components/permission-sets/permissionSetMeta';
import type { AccessEntry, UserAccess } from './access';

/** Plain words about one set or one group (never grant keys): what it brings, from its real data. */
export function plainLine(
  kind: 'set' | 'group',
  key: string,
  access: UserAccess,
  ctx: CatalogContext,
): string {
  if (kind === 'group') {
    const part = access.groupParts[key];
    const names = (part?.sets ?? []).map((s) => `«${s.label}»`);
    if (names.length === 0) return 'Todavía no suma ningún conjunto.';
    const cuts = part?.mutes.length ?? 0;
    const sum = `Suma ${joinWords(names)}`;
    return cuts > 0 ? `${sum} con ${cuts} ${cuts === 1 ? 'excepción' : 'excepciones'}.` : `${sum}.`;
  }
  const grants = access.setGrants[key] ?? [];
  const titles = reachedNames(buildAbilities({ grants, ...ctx }));
  const apps = appsOfGrants(grants).filter((a) => !titles.includes(a));
  const things = [...titles, ...apps];
  if (things.length === 0) return 'Todavía no da ningún permiso.';
  // A long list is not one plain line: three names and how many more.
  const shown = things.length > 4 ? [...things.slice(0, 3), `${things.length - 3} más`] : things;
  return `Permite trabajar con ${joinWords(shown)}.`;
}

function joinWords(words: string[]): string {
  return words.length < 2 ? (words[0] ?? '') : `${words.slice(0, -1).join(', ')} y ${words.at(-1)}`;
}

/** Grants the person ends up with: their own sets, plus each group's sets minus that group's exceptions. */
export function effectiveGrants(
  sets: AccessEntry[],
  groups: AccessEntry[],
  access: UserAccess,
): string[] {
  const own = sets.flatMap((s) => access.setGrants[s.key] ?? []);
  const viaGroups = groups.flatMap((g) => {
    const part = access.groupParts[g.key];
    const muted = new Set(part?.mutes ?? []);
    return (part?.sets ?? [])
      .flatMap((s) => access.setGrants[s.key] ?? [])
      .filter((grant) => !muted.has(grant));
  });
  return norm([...own, ...viaGroups]);
}

/** «Qué puede hacer» of a person: everything their sets and groups end up giving. */
export function personAbilities(
  sets: AccessEntry[],
  groups: AccessEntry[],
  access: UserAccess,
  ctx: CatalogContext,
): Abilities {
  return buildAbilities({ grants: effectiveGrants(sets, groups, access), ...ctx });
}
