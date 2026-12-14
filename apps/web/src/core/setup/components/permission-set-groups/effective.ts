/**
 * «Qué pueden hacer» of a group: the union of the grants of its included sets minus the grants its
 * exception takes away. The lines come from the same `buildSummary` the set editor uses; what an
 * exception removes is listed apart as «No pueden …», each with the exception that removes it.
 */
import { buildSummary, norm, type Summary } from '../permission-set-detail/model';
import { grantPhrase, lowerFirst, type CatalogContext } from '../permission-catalog/catalogRows';

export interface CutLine {
  key: string;
  /** «No pueden eliminar pedidos» */
  text: string;
  /** Label of the exception that removes it. */
  by: string;
}

export interface EffectiveResult {
  summary: Summary;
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
  const summary = buildSummary({ grants: effective, ...input.ctx });
  // Only what the sets really give can be taken away: an exception on anything else changes nothing.
  const cut = union
    .filter((g) => muted.has(g))
    .map((key) => ({
      key,
      text: `No pueden ${lowerFirst(grantPhrase(key, input.ctx))}`,
      by: input.exceptionLabel,
    }))
    .sort((a, b) => a.text.localeCompare(b.text, 'es'));
  return { summary, cut, union };
}
