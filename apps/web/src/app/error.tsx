'use client';

import { CrashScreen, FullPage, type CrashProps } from '@/core/components/errors/ErrorScreen';

export default function RootError(props: CrashProps) {
  return (
    <FullPage>
      <CrashScreen {...props} />
    </FullPage>
  );
}
