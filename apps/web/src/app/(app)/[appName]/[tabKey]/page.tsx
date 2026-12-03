import React from 'react';
import { cookies } from 'next/headers';
import { verifyToken } from '@/core/auth/jwt';
import { findTabInNav } from '@/core/navigation';
import { getRegisteredComponent } from '@/core/registry/componentRegistry';
import { mergedRegistry } from '@/core/registry/registry.custom';
import TabPlaceholder from '@/core/components/ui/TabPlaceholder';
import { resolveCustomNavigation } from '@/custom/components/navigation/customNavigation';
import { resolveDynamicTab } from '@/custom/components/navigation/resolveDynamicTab';
import { isTabAvailable } from '@/core/setup/permissions/tabCatalog';
import { tabAllowedByRequiredPermission } from '@/core/navigation/filterNavByRequiredPermission';
import { assertAppAccessOrRedirect } from '@/core/auth/requireAppAccess';

interface PageProps {
  params: Promise<{
    appName: string;
    tabKey: string;
  }>;
}

async function fetchEffectivePermissions(
  cookieHeader: string,
): Promise<ReadonlySet<string>> {
  const base = (
    process.env.BACK_URL ??
    process.env.BRAVIK_BACK_URL ??
    'http://localhost:3001'
  ).replace(/\/$/, '');
  try {
    const res = await fetch(`${base}/api/auth/me`, {
      headers: { Cookie: cookieHeader },
      cache: 'no-store',
    });
    if (!res.ok) return new Set();
    const body = (await res.json()) as { user?: { permissions?: string[] } };
    return new Set(
      Array.isArray(body.user?.permissions) ? body.user.permissions : [],
    );
  } catch {
    return new Set();
  }
}

export default async function DynamicPage({ params }: PageProps) {
  const { appName, tabKey } = await params;

  const cookieStore = await cookies();
  const sessionToken = cookieStore.get('vantegrate_session')?.value;

  if (!sessionToken) {
    return (
      <div className="p-8 text-center bg-surface border border-border-subtle rounded-lg">
        <h2 className="text-xl font-bold text-red-500 mb-2">No Autorizado</h2>
        <p className="text-slate-500">
          Inicia sesión para acceder a este recurso.
        </p>
      </div>
    );
  }

  await assertAppAccessOrRedirect(appName);

  const decoded = verifyToken(sessionToken);
  if (!decoded) {
    return (
      <div className="p-8 text-center bg-surface border border-border-subtle rounded-lg">
        <h2 className="text-xl font-bold text-red-500 mb-2">Sesión Inválida</h2>
        <p className="text-slate-500">
          Tu sesión ha expirado o es inválida.
        </p>
      </div>
    );
  }

  const navigation = await resolveCustomNavigation(
    decoded.profile as 'admin' | 'user',
  );
  const { hasAccess, tab } = findTabInNav(navigation, appName, tabKey);

  if (!hasAccess || !tab) {
    return <TabPlaceholder appName={appName} tabKey={tabKey} />;
  }

  const permissions = await fetchEffectivePermissions(`vantegrate_session=${sessionToken}`);
  if (!tabAllowedByRequiredPermission(tab, permissions)) {
    return <TabPlaceholder appName={appName} tabKey={tabKey} />;
  }
  if (!isTabAvailable(permissions, appName, tab.SLUG)) {
    return <TabPlaceholder appName={appName} tabKey={tabKey} />;
  }

  // Dynamic-tab branch (REQ-DYN-006): tab-dynamic-* dispatches to
  // EntityScreen via bindEntityScreen, bypassing the component registry.
  if (tab.ID.startsWith('tab-dynamic-')) {
    return resolveDynamicTab({ appName, tabKey, tab });
  }

  const PageComponent = getRegisteredComponent(
    mergedRegistry,
    tab.COMPONENT_KEY,
  );

  if (!PageComponent) {
    return (
      <TabPlaceholder
        appName={appName}
        tabKey={tabKey}
        componentKey={tab.COMPONENT_KEY}
      />
    );
  }

  // Render via createElement so the resolved component is referenced
  // (not bound to a const during render) — satisfies the
  // react-hooks/static-components rule in a Server Component context.
  return React.createElement(PageComponent);
}
