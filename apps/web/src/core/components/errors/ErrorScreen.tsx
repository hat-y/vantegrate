'use client';

import { useEffect, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import EmptyState from '@/core/components/ui/EmptyState';

const BUTTON =
  'inline-flex min-h-11 w-full items-center justify-center rounded-lg border px-5 text-sm font-semibold transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 disabled:opacity-50 sm:min-h-10 sm:w-auto';
const PRIMARY = `${BUTTON} border-primary bg-primary text-surface hover:bg-primary-strong`;
const SECONDARY = `${BUTTON} border-border-subtle bg-surface text-text-main hover:bg-surface-alt`;

export interface ErrorScreenProps {
  title: string;
  message: string;
  onRetry?: () => void;
  retrying?: boolean;
  role?: 'alert';
}

export function ErrorScreen({ title, message, onRetry, retrying = false, role }: ErrorScreenProps) {
  return (
    <div role={role} className="w-full">
      <EmptyState
        title={title}
        description={message}
        action={
          <div className="flex flex-col items-center gap-3 sm:flex-row sm:justify-center">
            {onRetry ? (
              <button type="button" onClick={onRetry} disabled={retrying} className={PRIMARY}>
                Reintentar
              </button>
            ) : null}
            {/* A full load, not a client navigation: it also resets whatever broke. */}
            {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
            <a href="/inicio" className={onRetry ? SECONDARY : PRIMARY}>
              Ir al inicio
            </a>
          </div>
        }
      />
    </div>
  );
}

/** A server page whose data did not load: «Reintentar» renders it again on the server. */
export function LoadError({ title = 'No se pudo cargar', message }: { title?: string; message: string }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  return (
    <ErrorScreen
      role="alert"
      title={title}
      message={message}
      retrying={pending}
      onRetry={() => startTransition(() => router.refresh())}
    />
  );
}

export interface CrashProps {
  error: Error & { digest?: string };
  unstable_retry: () => void;
}

/** Body of every `error.tsx`. `unstable_retry` refetches the server data; `reset` would not. */
export function CrashScreen({ error, unstable_retry }: CrashProps) {
  useEffect(() => {
    console.error(error);
  }, [error]);
  return (
    <ErrorScreen
      role="alert"
      title="Algo salió mal"
      message="No pudimos mostrar esta pantalla. Probá de nuevo en unos minutos."
      onRetry={() => unstable_retry()}
    />
  );
}

export function NotFoundScreen() {
  return (
    <ErrorScreen
      title="No encontramos esta página"
      message="Puede que el registro ya no exista o que la dirección esté mal escrita."
    />
  );
}

/** Centers a screen that has no app shell around it. */
export function FullPage({ children }: { children: React.ReactNode }) {
  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-xl items-center justify-center p-4">
      {children}
    </main>
  );
}
