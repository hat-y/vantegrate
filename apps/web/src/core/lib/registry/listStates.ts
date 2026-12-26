/**
 * The states of a list (sellium-excel S8): which there are, and what each adds to the question of
 * the list. The state travels in the address as `?state=`, on top of the person's filters.
 */

import type { FieldDefinition } from '@/core/types/customObjects';
import { parseFilterLogic, serializeFilterLogic, MAX_FILTER_LOGIC_DEPTH } from '@/core/lib/filterLogic';
import { listProfile, type ExtraState, type StateCondition } from './listProfiles';
import { fieldBaseName } from './defaultListColumns';
import { picklistOptionsFromField } from './picklistLabels';
import { statusVariant } from '@/core/components/ui/statusVariant';

const DOTS: Record<ReturnType<typeof statusVariant>, string> = {
  primary: 'bg-primary',
  neutral: 'bg-text-muted',
  success: 'bg-status-success',
  warning: 'bg-status-warning',
  info: 'bg-status-info',
  danger: 'bg-status-danger',
};

export type ListState = ExtraState;

/** «Activos», «Borradores»: the label of an option as the name of those in it. */
const plural = (label: string) => (/[aeiouáéíóú]$/i.test(label) ? `${label}s` : `${label}es`);

/** The states offered to who reads `fields`; none for an object without them. */
export function listStates(objectKey: string, fields: ReadonlyArray<FieldDefinition>): ListState[] {
  const profile = listProfile(objectKey);
  if (!profile) return [];
  const byName = new Map(fields.map((f) => [fieldBaseName(f.apiName), f]));
  const status = profile.statusStates ? byName.get('status') : undefined;
  const ofStatus = (status ? picklistOptionsFromField(status) : []).map(
    (option): ListState => ({
      id: option.value,
      label: plural(option.label),
      dot: DOTS[statusVariant(option.value)],
      needs: ['status'],
      condition: {
        field: status!.apiName.replace(/__c$/, ''),
        alternatives: [
          { op: '', value: option.value },
          { op: '__in', value: option.value },
        ],
      },
    }),
  );
  const extra = (profile.states ?? []).filter((s) => s.needs.every((n) => byName.has(n.toLowerCase())));
  return [...ofStatus, ...extra];
}

export interface ListQuestion {
  filter: Record<string, string>;
  filterLogic: string | null;
  lowStock: boolean;
}

/** The logic with one more condition that must also hold; `undefined` when it cannot be said. */
function andAlso(logic: string, leaf: number): string | undefined {
  try {
    const tree = parseFilterLogic(logic);
    if (tree.logic === 'and') return serializeFilterLogic({ logic: 'and', clauses: [...tree.clauses, leaf] });
    const depth = tree.clauses.some((c) => typeof c !== 'number') ? 2 : 1;
    if (depth + 1 > MAX_FILTER_LOGIC_DEPTH) return undefined;
    return serializeFilterLogic({ logic: 'and', clauses: [tree, leaf] });
  } catch {
    return undefined;
  }
}

function added(question: ListQuestion, condition: StateCondition): ListQuestion | undefined {
  const free = condition.alternatives
    .map((a) => ({ key: `${condition.field}${a.op}`, value: a.value }))
    .find((a) => !(a.key in question.filter));
  if (!free) return undefined;
  const filter = { ...question.filter, [free.key]: free.value };
  if (!question.filterLogic) return { ...question, filter };
  const filterLogic = andAlso(question.filterLogic, Object.keys(filter).length);
  return filterLogic ? { ...question, filter, filterLogic } : undefined;
}

/** The question of the list within a state; `undefined` when the two cannot be asked together. */
export function withState<T extends ListQuestion>(question: T, state: ListState): T | undefined {
  if (state.lowStock) return { ...question, lowStock: true };
  if (!state.condition) return question;
  const next = added(question, state.condition);
  return next ? { ...question, ...next } : undefined;
}
