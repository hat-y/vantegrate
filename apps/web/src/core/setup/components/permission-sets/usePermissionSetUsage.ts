'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { listPermissionSetAssignments, listPermissionSetGroups } from '../../permissions/client';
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
export async function loadSetUsage(set: PermissionSetDto): Promise<SetUsage> {
  const counted = peopleOf(set);
  const [people, groups] = await Promise.all([
    counted !== null
      ? Promise.resolve(counted)
      : listPermissionSetAssignments(set.key).then((a) => a.length),
    listPermissionSetGroups(),
  ]);
  return { people, groups: groupsWith(groups, set.key) };
}

/**
 * People come from the counts of the list response (no request per set); the groups of every set
 * come from ONE groups request. A set without a count has `people: null` (the list shows «—»).
 * If the groups cannot be read, no set shows groups.
 */
export function usePermissionSetUsage(sets: readonly PermissionSetDto[]): Map<string, SetUsage> {
  const [groups, setGroups] = useState<PermissionSetGroupDto[]>([]);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    listPermissionSetGroups().then(
      (g) => {
        if (mounted.current) setGroups(g);
      },
      () => undefined,
    );
    return () => {
      mounted.current = false;
    };
  }, []);

  return useMemo(() => {
    const usage = new Map<string, SetUsage>();
    for (const s of sets) usage.set(s.key, { people: peopleOf(s), groups: groupsWith(groups, s.key) });
    return usage;
  }, [sets, groups]);
}
