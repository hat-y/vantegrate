/**
 * One query key and one request per resource of Setup, and what to read again after a change.
 * Keys that already live next to their client (company, currency, mail, credentials, VantiOS) stay
 * there.
 */

import type { QueryClient } from '@tanstack/react-query';
import { chatKeys } from '@/core/modules/chat/lib/chatConsoleQueries';
import { invalidateNavigation } from '@/core/navigation/navigationStore';
import type { ChatFoldersAdminDto, SelliumChatMonthDto, SelliumPanelDto } from '@vantegrate/api-types';
import { NAVIGATION_QUERY_KEY, fetchNavigation } from './components/companyApps/client';
import {
  fetchObjectCatalog,
  fetchTabCatalog,
  getMutingSet,
  listAssignableUsers,
  listPermissionSetAssignments,
  listPermissionSetGroupAssignments,
  listPermissionSetGroups,
  listPermissionSets,
} from './permissions/client';
import { announceShellStale } from './shellRefresh';

export const PERMISSION_SETS_KEY = ['setup', 'permission-sets'] as const;
export const PERMISSION_SET_GROUPS_KEY = ['setup', 'permission-set-groups'] as const;
export const USERS_QUERY_KEY = ['setup', 'users'] as const;
export const OBJECT_CATALOG_KEY = ['setup', 'object-catalog'] as const;
export const TAB_CATALOG_KEY = ['setup', 'tab-catalog'] as const;
export const ME_KEY = ['setup', 'me'] as const;
export const CHAT_FOLDERS_KEY = ['setup', 'chat-folders'] as const;
export const SELLIUM_PANEL_KEY = ['setup', 'sellium-panel'] as const;
/** The same keys the Arconte screens use, so what one saves the others see. */
export const ARCONTE_SETTINGS_KEY = ['arconte', 'settings'] as const;
export const arconteInsightsKey = (days: number) => ['arconte', 'insights', days] as const;

export const setPeopleKey = (key: string) => ['setup', 'set-people', key] as const;
export const groupPeopleKey = (key: string) => ['setup', 'group-people', key] as const;
export const mutingSetKeyOf = (key: string | null) => ['setup', 'muting-set', key] as const;

export const permissionSetsQuery = { queryKey: PERMISSION_SETS_KEY, queryFn: listPermissionSets, retry: false };
export const permissionSetGroupsQuery = {
  queryKey: PERMISSION_SET_GROUPS_KEY,
  queryFn: listPermissionSetGroups,
  retry: false,
};
export const usersQuery = { queryKey: USERS_QUERY_KEY, queryFn: listAssignableUsers, retry: false };
export const assignmentsQuery = (kind: 'set' | 'group', id: string) => ({
  queryKey: ['setup', 'assignments', kind, id] as const,
  queryFn: () => (kind === 'set' ? listPermissionSetAssignments(id) : listPermissionSetGroupAssignments(id)),
  retry: false,
});
export const companyNavigationQuery = { queryKey: NAVIGATION_QUERY_KEY, queryFn: fetchNavigation, retry: false };

/**
 * What the page of a set or a group asks for beyond its row, asked while the row is pointed at or
 * focused. The page shows it at once and reads it again.
 */
export function prefetchPermissionPage(client: QueryClient, group?: { key: string; mutingSetKey?: string | null }): void {
  const ahead = { retry: false, staleTime: 30_000 };
  void client.prefetchQuery({ queryKey: OBJECT_CATALOG_KEY, queryFn: fetchObjectCatalog, ...ahead });
  void client.prefetchQuery({ queryKey: TAB_CATALOG_KEY, queryFn: fetchTabCatalog, ...ahead });
  if (!group) return;
  void client.prefetchQuery({ ...assignmentsQuery('group', group.key), ...ahead });
  const muting = group.mutingSetKey;
  if (muting) {
    void client.prefetchQuery({ queryKey: mutingSetKeyOf(muting), queryFn: () => getMutingSet(muting), ...ahead });
  }
}

/** A read of the BFF for the routes that have no client of their own; rejects with the status. */
export async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { cache: 'no-store' });
  if (!res.ok) throw Object.assign(new Error(`GET ${url}`), { status: res.status });
  return (await res.json()) as T;
}

export interface Me {
  modules?: unknown;
  user?: { email?: unknown; permissions?: unknown };
  actingAs?: unknown;
}
/** `/api/auth/me`, asked once however many boxes need it. */
export const meQuery = { queryKey: ME_KEY, queryFn: () => getJson<Me>('/api/auth/me'), retry: false };

export const chatFoldersQuery = {
  queryKey: CHAT_FOLDERS_KEY,
  queryFn: () => getJson<ChatFoldersAdminDto>('/api/setup/chat-folders'),
};
export const selliumPanelQuery = {
  queryKey: SELLIUM_PANEL_KEY,
  queryFn: () => getJson<SelliumPanelDto>('/api/sellium/panel'),
};

/** The chat figures of the month: its own read, apart from the panel the home asks all the time. */
export const selliumChatMonthQuery = {
  queryKey: ['setup', 'sellium-chat-month'] as const,
  queryFn: () => getJson<SelliumChatMonthDto>('/api/sellium/chat-month'),
};

/** The grants behind the figures of the month: a page that knows them does not ask what is refused. */
export const CHAT_READ_PERMISSION = 'tool.chat-console-read:execute';
export const CONVERSATIONS_PERMISSION = 'tool.vantios-conversations:execute';

/** Everything that says who holds what. */
const ACCESS_ROOTS: readonly (readonly string[])[] = [
  PERMISSION_SETS_KEY,
  PERMISSION_SET_GROUPS_KEY,
  USERS_QUERY_KEY,
  ['setup', 'assignments'],
  ['setup', 'set-people'],
  ['setup', 'group-people'],
  ['setup', 'muting-set'],
  ['setup', 'set-usage'],
  ME_KEY,
];

/**
 * After any change of sets, groups, assignments or people. It may be the caller's own access, so the
 * menu and the server frame of Setup are read again too. `except` is a query the caller refetches
 * itself.
 */
export function accessChanged(client: QueryClient, except?: readonly unknown[]): void {
  const skip = except ? JSON.stringify(except) : null;
  const predicate = (q: { queryKey: readonly unknown[] }) => JSON.stringify(q.queryKey) !== skip;
  // Invalidating joins a first load that is still running, and the parts a combined read asked for
  // (`fetchQuery`): both left before the change. They are stopped first, then everything is read again.
  void Promise.all(ACCESS_ROOTS.map((queryKey) => client.cancelQueries({ queryKey, predicate }))).then(() => {
    for (const queryKey of ACCESS_ROOTS) void client.invalidateQueries({ queryKey, predicate });
  });
  void invalidateNavigation();
  announceShellStale();
}

/** After a photo changed: every list of people and the operators of the chat bring the new address. */
export function photosChanged(client: QueryClient): void {
  accessChanged(client);
  void client.invalidateQueries({ queryKey: chatKeys.operators });
}

/** After a change in the apps and screens of the company. */
export function companyNavigationChanged(client: QueryClient): Promise<void> {
  void client.invalidateQueries({ queryKey: TAB_CATALOG_KEY });
  void invalidateNavigation();
  return client.invalidateQueries({ queryKey: NAVIGATION_QUERY_KEY });
}
