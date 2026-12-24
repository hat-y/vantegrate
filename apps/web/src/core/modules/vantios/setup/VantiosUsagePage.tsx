'use client';

import React, { useEffect, useSyncExternalStore } from 'react';
import { useRouter } from 'next/navigation';
import { AppAiUsagePage } from './AiUsagePages';
import { MODEL_PAGE } from './usageBreakdown';

const subscribeToHash = (notify: () => void) => {
  window.addEventListener('hashchange', notify);
  return () => window.removeEventListener('hashchange', notify);
};

/** The models moved to their own page: an old link to their section here goes there. */
function ToModelPage() {
  const router = useRouter();
  useEffect(() => router.replace(MODEL_PAGE), [router]);
  return null;
}

/** Setup → VantiOS → Consumo y tope. It keeps the address VantiOS had for the whole spend. */
export function VantiosUsagePage({ canChooseModels = false }: { canChooseModels?: boolean }) {
  const hash = useSyncExternalStore(subscribeToHash, () => window.location.hash, () => '');
  return (
    <>
      {canChooseModels && hash === '#modelos' ? <ToModelPage /> : null}
      <AppAiUsagePage app="vantios" />
    </>
  );
}
