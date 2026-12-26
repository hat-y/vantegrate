/** The states of a list with how many records each holds (sellium-excel S8). */

import StateFilters from '@/core/components/ui/StateFilters';

export interface ListStateLink {
  id: string;
  label: string;
  dot?: string;
  separated?: boolean;
  href: string;
  /** `null`: not known, never a zero. */
  count: number | null;
  current: boolean;
}

export default function ListStates({ states }: { states: ListStateLink[] }) {
  return (
    <StateFilters
      items={states.map(({ id, count, ...state }) => ({
        ...state,
        key: id,
        count: count === null ? '—' : count.toLocaleString('es-AR'),
      }))}
    />
  );
}
