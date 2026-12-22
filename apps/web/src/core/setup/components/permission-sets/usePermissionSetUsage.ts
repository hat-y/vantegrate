'use client';

import { useMemo } from 'react';
import { useQuery, type QueryClient } from '@tanstack/react-query';
import { assignmentsQuery, permissionSetGroupsQuery } from '../../queryKeys';
import type { PermissionSetDto, PermissionSetGroupDto } from '../../permissions/types';

/**
 * What the API says about one set: people who hold it (directly or through a group, distinct) and
 * the groups that include it. `people` is `null` when the API sent no count: never a made-up 0.
 */
export type SetUsage = { people: number | null; groups: string[] };

function groupsWith(groups: PermissionSetGroupDto[], setKey: string): string[] {
  return groups
    .filter((g) => g.componentSets.some((comp) => comp.key === setKey))
    .map((g) => g.label || g.key);
}

/** The count the list response carries for a set, or `null` when it is absent. */
export function peopleOf(set: PermissionSetDto): number | null {
  return typeof set.peopleTotal === 'number' ? set.peopleTotal : null;
}

/** One-set lookup for the delete dialog: the list count when there is one, else the assignments. */
export async function loadSetUsage(set: PermissionSetDto, client: QueryClient): Promise<SetUsage> {
  const counted = peopleOf(set);
  const [people, groups] = await Promise.all([
    counted !== null
      ? Promise.resolve(counted)
      : client.fetchQuery(assignmentsQuery('set', set.key)).then((a) => a.length),
    client.fetchQuery(permissionSetGroupsQuery),
  ]);
  return { people, groups: groupsWith(groups, set.key) };
}

/**
 * People come from the counts of the list response (no request per set); the groups of every set
 * come from ONE groups request. A set without a count has `people: null` (the list shows «—»).
 * If the groups cannot be read, no set shows groups.
 */
export function usePermissionSetUsage(sets: readonly PermissionSetDto[]): Map<string, SetUsage> {
  const { data } = useQuery(permissionSetGroupsQuery);

  return useMemo(() => {
    const usage = new Map<string, SetUsage>();
    for (const s of sets) usage.set(s.key, { people: peopleOf(s), groups: groupsWith(data ?? [], s.key) });
    return usage;
  }, [sets, data]);
}
