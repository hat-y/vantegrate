'use client';

import { useRouter } from 'next/navigation';

export default function LoadError({ message }: { message: string }) {
  const router = useRouter();
  return (
    <div
      role="alert"
      className="rounded-xl border border-status-danger/30 bg-surface px-6 py-10 text-center shadow-card"
    >
      <p className="text-sm text-status-danger">{message}</p>
      <button
        type="button"
        onClick={() => router.refresh()}
        className="mt-3 inline-flex min-h-9 items-center rounded-md border border-border-strong px-3 text-sm font-semibold text-text-main hover:bg-surface-alt focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
      >
        Reintentar
      </button>
    </div>
  );
}
