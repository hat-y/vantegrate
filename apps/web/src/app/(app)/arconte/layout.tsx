import type { ReactNode } from 'react';
import { assertAppAccessOrRedirect } from '@/core/auth/requireAppAccess';

export default async function ArconteLayout({
  children,
}: {
  children: ReactNode;
}) {
  await assertAppAccessOrRedirect('arconte');
  return children;
}
