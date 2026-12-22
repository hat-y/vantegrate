import { userMessage } from '@/core/lib/errors/userError';

/** Next's redirect / notFound travel as errors with a digest: they must keep travelling. */
export function rethrowNavigation(err: unknown): void {
  const digest = (err as { digest?: unknown } | null)?.digest;
  if (typeof digest === 'string' && digest.startsWith('NEXT_')) throw err;
}

export function actionFailure(err: unknown, fallback: string): { error: string } {
  rethrowNavigation(err);
  return { error: userMessage(err, fallback) };
}
