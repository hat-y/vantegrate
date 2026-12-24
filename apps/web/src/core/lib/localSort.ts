/** Order of a table whose every row is in the page, with the rules of the lists of the platform. */

import type { DataTableSort } from '@/core/components/ui/DataTable';

export type SortValue = string | number | null | undefined;

const SPANISH = new Intl.Collator('es', { sensitivity: 'base' });

const isEmpty = (value: SortValue) => value == null || value === '';

/** Text as in Spanish, numbers as numbers, empty values last in both directions. */
export function sortRows<T>(
  rows: readonly T[],
  sort: DataTableSort | null,
  values: Readonly<Record<string, (row: T) => SortValue>>,
): readonly T[] {
  const value = sort && values[sort.key];
  if (!sort || !value) return rows;
  const sign = sort.direction === 'asc' ? 1 : -1;
  return [...rows].sort((a, b) => {
    const [x, y] = [value(a), value(b)];
    if (isEmpty(x) || isEmpty(y)) return Number(isEmpty(x)) - Number(isEmpty(y));
    return sign * (typeof x === 'number' && typeof y === 'number' ? x - y : SPANISH.compare(String(x), String(y)));
  });
}
