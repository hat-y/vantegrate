'use client';

import { useState } from 'react';
import { userMessage } from '@/core/lib/errors/userError';
import { downloadFile } from './download';

/** One download at a time, with what to say when it fails. */
export function useDownload() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (url: string) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await downloadFile(url);
    } catch (failed) {
      setError(userMessage(failed, 'No se pudo generar el archivo. No se descargó nada.'));
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, run };
}
