import type { AssignableUser } from '@vantegrate/api-types';
import {
  listPermissionSetAssignments,
  listPermissionSetGroupAssignments,
  listPermissionSetGroups,
  listPermissionSets,
} from '../permissions/client';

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
}

export const USER_ACCESS_QUERY_KEY = ['setup', 'users', 'access'] as const;

/**
 * Who holds what. The backend has no «assignments of a user» route, so the picture is built from
 * the assignments of every set and every group (the same routes the permission screens use).
 */
export async function loadUserAccess(): Promise<UserAccess> {
  const [sets, groups] = await Promise.all([listPermissionSets(), listPermissionSetGroups()]);
  const [setRows, groupRows] = await Promise.all([
    Promise.all(sets.map((set) => listPermissionSetAssignments(set.key))),
    Promise.all(groups.map((group) => listPermissionSetGroupAssignments(group.key))),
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
  };
}

export const NO_ACCESS = { sets: [], groups: [] } as { sets: AccessEntry[]; groups: AccessEntry[] };

export function userStateLabel(user: Pick<AssignableUser, 'isActive'>): string {
  return user.isActive ? 'Activo' : 'Inactivo';
}
