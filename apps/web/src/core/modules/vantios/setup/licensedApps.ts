'use client';

import { useQuery } from '@tanstack/react-query';

/** The apps a tenant can license for VantiOS, with the module keys of their licence (`modules` of `/me`). */
const APP_LICENCES = [
  { slug: 'arconte', modules: ['arconte'] },
  { slug: 'sellium', modules: ['sellium-chat', 'sellium-orders'] },
] as const;

export type LicensedApp = (typeof APP_LICENCES)[number]['slug'];

const ME_MODULES_KEY = ['setup', 'vantios', 'me-modules'] as const;

/** Slugs of the apps the tenant is licensed for, from `/api/auth/me`; none until it loads (or if it fails). */
export function useLicensedApps(): { apps: LicensedApp[]; loading: boolean; failed: boolean; retry: () => void } {
  const me = useQuery({
    queryKey: ME_MODULES_KEY,
    queryFn: async () => {
      const res = await fetch('/api/auth/me', { cache: 'no-store' });
      if (!res.ok) throw new Error(`Error ${res.status}`);
      const body = (await res.json()) as { modules?: unknown };
      return Array.isArray(body.modules) ? body.modules.filter((m): m is string => typeof m === 'string') : [];
    },
    retry: false,
  });
  const modules = me.data ?? [];
  return {
    apps: APP_LICENCES.filter((a) => a.modules.some((m) => modules.includes(m))).map((a) => a.slug),
    loading: me.isPending,
    failed: me.isError,
    retry: () => void me.refetch(),
  };
}
