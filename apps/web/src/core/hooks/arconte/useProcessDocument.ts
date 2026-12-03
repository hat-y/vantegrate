'use client';

import { useState, useCallback } from 'react';
import { arconteApi, ArconteApiError } from '@/core/lib/arconte/api';
import type { ProcessRequest, RunResponse } from '@/core/lib/arconte/backend';

/**
 * Status codes that indicate the backend module is not yet deployed or
 * is unreachable. Per REQ-ARCONTE-025 (graceful UX), these trigger the
 * `<BackendInitializingNotice />` instead of a generic error toast.
 */
function isBackendInitializing(status: number): boolean {
  return status === 404 || status === 502 || status === 503;
}

export type RunResult = RunResponse['results'][number];

export interface RunPayload {
  base64: string;
  mime: string;
  models: string[];
  prompt?: string;
  schemaHint?: string;
}

export function useProcessDocument() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ code: string; message: string; isBackendInitializing: boolean } | null>(null);
  const [results, setResults] = useState<RunResult[]>([]);

  const run = useCallback(async (payload: RunPayload) => {
    setBusy(true);
    setError(null);
    setResults([]);

    try {
      const body: ProcessRequest = {
        base64: payload.base64,
        mime: payload.mime,
        models: payload.models,
        prompt: payload.prompt,
        schemaHint: payload.schemaHint,
      };
      const response = await arconteApi.process(body);
      setResults(response.results);
    } catch (err: unknown) {
      if (err instanceof ArconteApiError) {
        setError({
          code: String(err.status),
          message: err.message,
          isBackendInitializing: isBackendInitializing(err.status),
        });
      } else {
        setError({
          code: 'UNKNOWN',
          message: err instanceof Error ? err.message : String(err),
          isBackendInitializing: false,
        });
      }
    } finally {
      setBusy(false);
    }
  }, []);

  const reset = useCallback(() => {
    setResults([]);
    setError(null);
  }, []);

  return { busy, error, results, run, reset };
}
