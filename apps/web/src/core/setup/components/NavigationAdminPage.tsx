'use client';

import React from 'react';
import { useSearchParams } from 'next/navigation';
import { AppList } from './companyApps/AppList';
import { AppPage } from './companyApps/AppPage';
import { FullNavigationPage } from './companyApps/FullNavigationPage';

/**
 * Setup → Empresa → Apps de la empresa. The page of one app is `?app=<slug>`, so it survives a reload
 * and the back button; `?vista=completa` is the unlinked view with creation and hiding.
 */
export function NavigationAdminPage() {
  const params = useSearchParams();
  if (params.get('vista') === 'completa') return <FullNavigationPage />;
  const slug = params.get('app');
  return slug ? <AppPage key={slug} slug={slug} /> : <AppList />;
}
