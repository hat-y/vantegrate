'use client';

import { useQuery, type QueryClient } from '@tanstack/react-query';
import {
  assignmentsQuery,
  groupPeopleKey,
  permissionSetGroupsQuery,
  setPeopleKey,
  usersQuery,
} from '../../queryKeys';
import { isAssignableUserRow } from '../../permissions/objectCatalog';
import type { AssignableUserDto } from '../../permissions/types';

export type SetPerson = {
  user: AssignableUserDto;
  /** Assigned to the person themselves. */
  direct: boolean;
  /** When it was assigned to them, if it was. */
  since?: string;
  /** Groups that include the set and have this person. */
  groups: { key: string; label: string }[];
};

async function loadGroups(client: QueryClient, setKey: string) {
  const groups = (await client.fetchQuery(permissionSetGroupsQuery)).filter((g) =>
    g.componentSets.some((c) => c.key === setKey),
  );
  return Promise.all(
    groups.map(async (g) => ({
      key: g.key,
      label: g.label || g.key,
      userIds: new Set((await client.fetchQuery(assignmentsQuery('group', g.key))).map((a) => a.userId)),
    })),
  );
}

/** Who has a set, directly or through a group. A failure of the groups leaves the direct ones. */
export function useSetPeople(setKey: string, enabled = true) {
  return useQuery({
    queryKey: setPeopleKey(setKey),
    enabled,
    queryFn: async ({ client }) => {
      const [assignments, users, groups] = await Promise.all([
        client.fetchQuery(assignmentsQuery('set', setKey)),
        client.fetchQuery(usersQuery),
        loadGroups(client, setKey).catch(() => null),
      ]);
      const direct = new Map(assignments.map((a) => [a.userId, a.grantedAt]));
      const assignable = users.filter(isAssignableUserRow);
      const people: SetPerson[] = assignable
        .map((user) => ({
          user,
          direct: direct.has(user.id),
          since: direct.get(user.id),
          groups: (groups ?? []).filter((g) => g.userIds.has(user.id)).map(({ key, label }) => ({ key, label })),
        }))
        .filter((p) => p.direct || p.groups.length > 0);
      return { people, users: assignable, direct, groupsFailed: groups === null };
    },
    retry: false,
  });
}

/** Who is in a group. Same shape as the people of a set, all of them direct. */
export function useGroupPeople(groupKey: string, enabled = true) {
  return useQuery({
    queryKey: groupPeopleKey(groupKey),
    enabled,
    queryFn: async ({ client }) => {
      const [assignments, users] = await Promise.all([
        client.fetchQuery(assignmentsQuery('group', groupKey)),
        client.fetchQuery(usersQuery),
      ]);
      const direct = new Map(assignments.map((a) => [a.userId, a.grantedAt]));
      const assignable = users.filter(isAssignableUserRow);
      const people: SetPerson[] = assignable
        .filter((user) => direct.has(user.id))
        .map((user) => ({ user, direct: true, since: direct.get(user.id), groups: [] }));
      return { people, users: assignable, direct, groupsFailed: false };
    },
    retry: false,
  });
}
