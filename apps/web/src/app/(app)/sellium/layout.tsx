import type { ReactNode } from 'react';
import { assertAppAccessOrRedirect } from '@/core/auth/requireAppAccess';

export default async function SelliumLayout({
  children,
}: {
  children: ReactNode;
}) {
  await assertAppAccessOrRedirect('sellium');
  return children;
}
