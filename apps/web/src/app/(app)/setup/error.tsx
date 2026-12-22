'use client';

import { CrashScreen, type CrashProps } from '@/core/components/errors/ErrorScreen';

export default function SetupError(props: CrashProps) {
  return <CrashScreen {...props} />;
}
