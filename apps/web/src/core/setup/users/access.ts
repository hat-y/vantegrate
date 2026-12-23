import type { AssignableUser } from '@vantegrate/api-types';
import type { QueryClient } from '@tanstack/react-query';
import { getMutingSet } from '../permissions/client';
import { assignmentsQuery, permissionSetGroupsQuery, permissionSetsQuery } from '../queryKeys';

/** A set or group a person holds directly. */
export interface AccessEntry {
  key: string;
  label: string;
}

export interface UserAccess {
  /** Every set and group that can be assigned, for the «Agregar» selects. */
  sets: { key: string; label: string }[];
  groups: { key: string; label: string }[];
  byUser: Record<string, { sets: AccessEntry[]; groups: AccessEntry[] }>;
  /** Grants of every set, to say in plain words what a set or a group brings. */
  setGrants: Record<string, string[]>;
  /** What each group is made of: the sets it includes and the grants its exception takes away. */
  groupParts: Record<string, { sets: AccessEntry[]; mutes: string[] }>;
}

export const USER_ACCESS_QUERY_KEY = ['setup', 'users', 'access'] as const;

/**
 * Who holds what. The backend has no «assignments of a user» route, so the picture is built from
 * the assignments of every set and every group (the same routes the permission screens use).
 */
export async function loadUserAccess({ client }: { client: QueryClient }): Promise<UserAccess> {
  const [sets, groups] = await Promise.all([
    client.fetchQuery(permissionSetsQuery),
    client.fetchQuery(permissionSetGroupsQuery),
  ]);
  const [setRows, groupRows, mutingSets] = await Promise.all([
    Promise.all(sets.map((set) => client.fetchQuery(assignmentsQuery('set', set.key)))),
    Promise.all(groups.map((group) => client.fetchQuery(assignmentsQuery('group', group.key)))),
    Promise.all(groups.map((group) => (group.mutingSetKey ? getMutingSet(group.mutingSetKey) : null))),
  ]);
  const byUser: UserAccess['byUser'] = {};
  const slot = (userId: string) => (byUser[userId] ??= { sets: [], groups: [] });
  sets.forEach((set, i) =>
    setRows[i].forEach((a) =>
      slot(a.userId).sets.push({ key: set.key, label: set.label }),
    ),
  );
  groups.forEach((group, i) =>
    groupRows[i].forEach((a) =>
      slot(a.userId).groups.push({ key: group.key, label: group.label }),
    ),
  );
  return {
    sets: sets.map(({ key, label }) => ({ key, label })),
    groups: groups.map(({ key, label }) => ({ key, label })),
    byUser,
    setGrants: Object.fromEntries(sets.map((set) => [set.key, set.grants ?? []])),
    groupParts: Object.fromEntries(
      groups.map((group, i) => [
        group.key,
        {
          sets: (group.componentSets ?? []).map(({ key, label }) => ({ key, label })),
          mutes: mutingSets[i]?.mutes ?? [],
        },
      ]),
    ),
  };
}

export const NO_ACCESS = { sets: [], groups: [] } as { sets: AccessEntry[]; groups: AccessEntry[] };

export function userStateLabel(user: Pick<AssignableUser, 'isActive'>): string {
  return user.isActive ? 'Activo' : 'Inactivo';
}
