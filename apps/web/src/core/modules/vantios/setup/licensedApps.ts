'use client';

import { useQuery } from '@tanstack/react-query';
import { meQuery } from '@/core/setup/queryKeys';

/** The apps a tenant can license for VantiOS, with the module keys of their licence (`modules` of `/me`). */
const APP_LICENCES = [
  { slug: 'arconte', modules: ['arconte'] },
  { slug: 'sellium', modules: ['sellium-chat', 'sellium-orders'] },
] as const;

export type LicensedApp = (typeof APP_LICENCES)[number]['slug'];

/** Slugs of the apps the tenant is licensed for, from `/api/auth/me`; none until it loads (or if it fails). */
export function useLicensedApps(): { apps: LicensedApp[]; loading: boolean; failed: boolean; retry: () => void } {
  const me = useQuery(meQuery);
  const modules: unknown[] = Array.isArray(me.data?.modules) ? me.data.modules : [];
  return {
    apps: APP_LICENCES.filter((a) => a.modules.some((m) => modules.includes(m))).map((a) => a.slug),
    loading: me.isPending,
    failed: me.isError,
    retry: () => void me.refetch(),
  };
}
