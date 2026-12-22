'use client';

import { useRouter } from 'next/navigation';

/** «Reintentar» for what the server rendered: asks the route for its data again. */
export default function RetryButton() {
  const router = useRouter();
  return (
    <button
      type="button"
      onClick={() => router.refresh()}
      className="mt-3 inline-flex h-9 items-center rounded-lg border border-border-strong px-3 text-sm font-semibold text-text-main hover:bg-surface-alt focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
    >
      Reintentar
    </button>
  );
}
