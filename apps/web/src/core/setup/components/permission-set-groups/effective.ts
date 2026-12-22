/**
 * «Qué puede hacer» of a group: the union of the grants of its included sets minus the grants its
 * exception takes away, read by the same `buildAbilities` as a set. What an exception removes is
 * listed apart as «No pueden …», each with the exception that removes it.
 */
import { buildAbilities, type Abilities } from '../abilities/model';
import { norm } from '../permission-set-detail/model';
import { grantPhrase, lowerFirst, takesNothing, type CatalogContext } from './grantPhrase';

export interface CutLine {
  key: string;
  /** «No pueden eliminar pedidos» */
  text: string;
  /** Label of the exception that removes it. */
  by: string;
}

export interface EffectiveResult {
  abilities: Abilities;
  cut: CutLine[];
  union: string[];
}

export function unionOf(grantLists: ReadonlyArray<ReadonlyArray<string>>): string[] {
  return norm(grantLists.flat());
}

export function effectiveResult(input: {
  grantLists: ReadonlyArray<ReadonlyArray<string>>;
  mutes: ReadonlyArray<string>;
  exceptionLabel: string;
  ctx: CatalogContext;
}): EffectiveResult {
  const union = unionOf(input.grantLists);
  const muted = new Set(input.mutes);
  const effective = union.filter((g) => !muted.has(g));
  const abilities = buildAbilities({ grants: effective, ...input.ctx });
  // Only what the sets really give can be taken away: an exception on anything else changes nothing.
  const cut = union
    .filter((g) => muted.has(g) && !takesNothing(g, input.ctx))
    .map((key) => ({
      key,
      text: `No pueden ${lowerFirst(grantPhrase(key, input.ctx))}`,
      by: input.exceptionLabel,
    }))
    .sort((a, b) => a.text.localeCompare(b.text, 'es'));
  return { abilities, cut, union };
}
