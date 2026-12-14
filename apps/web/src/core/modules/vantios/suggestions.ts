import { useEffect, useState } from 'react';
import type { VantiosSuggestionsDto } from '@vantegrate/api-types';

/**
 * Welcome questions of an app (`GET /api/ai/suggestions?app=`): the ones the administrator set in
 * Setup, or the built-in ones. `null` while loading or if they cannot be read, so the caller
 * keeps its own defaults.
 */
export function useSuggestions(app: string | null): string[] | null {
  const [state, setState] = useState<{ app: string; questions: string[] } | null>(null);

  useEffect(() => {
    if (!app) return;
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch(`/api/ai/suggestions?app=${encodeURIComponent(app)}`);
        if (!res.ok) return;
        const dto = (await res.json()) as Partial<VantiosSuggestionsDto>;
        const questions = (dto.questions ?? []).filter((q) => q.trim().length > 0);
        if (!cancelled && questions.length > 0) setState({ app, questions });
      } catch {
        // Keep the defaults.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [app]);

  return app && state?.app === app ? state.questions : null;
}
