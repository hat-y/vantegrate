'use client';

import { useState, useCallback, useEffect, useRef, useMemo } from 'react';
import { Dropzone } from '@/core/components/arconte/Dropzone';
import { ModelMultiSelect } from '@/core/components/arconte/ModelMultiSelect';
import type { SelectMode } from '@/core/components/arconte/ModelMultiSelect';
import { PromptSchemaEditor } from '@/core/components/arconte/PromptSchemaEditor';
import { RunButton } from '@/core/components/arconte/RunButton';
import { RunResultsTable } from '@/core/components/arconte/RunResultsTable';
import { HistoryList } from '@/core/components/arconte/HistoryList';
import { ErrorToast } from '@/core/components/arconte/ErrorToast';
import { BackendInitializingNotice } from '@/core/components/arconte/BackendInitializingNotice';
import { useProcessDocument } from '@/core/hooks/arconte/useProcessDocument';
import { useLocalStorage, useLocalStorageString } from '@/core/hooks/useLocalStorage';
import { arconteApi } from '@/core/lib/arconte/api';
import type { RunListItem, RunDetail } from '@/core/lib/arconte/backend';
import { DEFAULT_MODEL_ID } from '@/core/lib/arconte/catalog';
import { extractFirstJson } from '@/core/lib/arconte/promptJson';

async function fileToBase64(file: File): Promise<{ base64: string; mime: string }> {
  const buf = await file.arrayBuffer();
  const bytes = new Uint8Array(buf);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  const base64 = btoa(binary);
  return { base64, mime: file.type || 'application/octet-stream' };
}

/**
 * Map an error from the Arconte hook to a user-facing message.
 * Internal details (env var names, file paths, stack traces, raw response
 * bodies) MUST NOT leak. Server-side logs carry the debug info.
 */
function friendlyErrorMessage(
  code: string,
  rawMessage: string,
  isBackendInitializing: boolean,
): string {
  if (isBackendInitializing) {
    // Rendered by <BackendInitializingNotice />, but keep a sane fallback.
    return 'El servicio no está disponible. Por favor, intenta en unos minutos.';
  }
  // Known 5xx → backend issue, never leak the raw message.
  if (code === '500' || code === '502' || code === '503' || code === '504') {
    return 'El servicio no está disponible. Por favor, intenta en unos minutos.';
  }
  if (code === '413') {
    return 'El archivo es demasiado grande. Máximo 16 MB.';
  }
  if (code === '401' || code === '403') {
    return 'Tu sesión expiró. Volvé a iniciar sesión.';
  }
  if (code === '400') {
    return 'No se pudo procesar el archivo. Verificá el formato y volvé a intentar.';
  }
  // Unknown code: only show the backend message if it looks safe (no
  // internal jargon). Otherwise return a generic fallback.
  const looksInternal =
    /undefined|null|NaN|\.tsx|\.ts:|stack:|Error:|trace/i.test(rawMessage) ||
    rawMessage.length > 200;
  if (looksInternal) {
    return 'Algo salió mal. Por favor, intenta de nuevo.';
  }
  return rawMessage;
}

interface SelectedFile {
  file: File;
  base64: string;
  mime: string;
  previewUrl: string;
}

type RunState = 'idle' | 'submitting' | 'error-initializing' | 'error-other';

export default function ArconteProcessPage() {
  const [selectedFile, setSelectedFile] = useState<SelectedFile | null>(null);
  const [isConverting, setIsConverting] = useState(false);
  const [mode, setMode] = useState<SelectMode>('single');
  const [selected, setSelected] = useState<string[]>([DEFAULT_MODEL_ID]);
  const [customId, setCustomId] = useState('');
  // Persisted instruction config (so the operator doesn't re-type every
  // session). Per-browser, not per-user; that matches the MVP scope.
  // Keys are namespaced with `arconte.instruction.v1.` so a future schema
  // change can migrate cleanly.
  const [presetId, setPresetId] = useLocalStorage<string>(
    'arconte.instruction.v1.presetId',
    'factura-ar',
  );
  const [prompt, setPrompt] = useLocalStorageString(
    'arconte.instruction.v1.prompt',
    '',
  );
  const [pageError, setPageError] = useState<string | null>(null);

  // The schema hint sent to the backend is derived from the prompt itself
  // (via `extractFirstJson`). The prompt is the single source of truth —
  // whatever JSON example the operator embedded in the instruction is what
  // we tell the backend to expect. If the prompt has no extractable JSON
  // we send nothing and let the model decide.
  const effectiveSchemaHint = useMemo<string | undefined>(() => {
    const parsed = extractFirstJson(prompt);
    return parsed === null || parsed === undefined ? undefined : JSON.stringify(parsed);
  }, [prompt]);

  const { busy, error, results, run, reset } = useProcessDocument();

  // Keep latest values in refs so the Dropzone's `onFile` handler is stable.
  const selectedFileRef = useRef(selectedFile);
  selectedFileRef.current = selectedFile;

  // ── History state ────────────────────────────────────────────────────
  const [historyRuns, setHistoryRuns] = useState<RunListItem[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [expandedRunId, setExpandedRunId] = useState<string | null>(null);
  const [selectedRun, setSelectedRun] = useState<RunDetail | null>(null);
  const [expandedLoading, setExpandedLoading] = useState(false);

  const refreshHistory = useCallback(async () => {
    setHistoryLoading(true);
    try {
      const res = await arconteApi.listRuns({ limit: 10 });
      setHistoryRuns(res.runs);
    } catch {
      // Silently ignore — history is best-effort UX.
    } finally {
      setHistoryLoading(false);
    }
  }, []);

  useEffect(() => {
    refreshHistory();
  }, [refreshHistory]);

  // Revoke any object URLs on unmount.
  useEffect(() => {
    return () => {
      if (selectedFileRef.current?.previewUrl) {
        URL.revokeObjectURL(selectedFileRef.current.previewUrl);
      }
    };
  }, []);

  const handleSelectRun = useCallback(async (runId: string) => {
    if (expandedRunId === runId) {
      setExpandedRunId(null);
      setSelectedRun(null);
      return;
    }
    setExpandedRunId(runId);
    setExpandedLoading(true);
    try {
      const detail = await arconteApi.getRun(runId);
      setSelectedRun(detail);
    } catch {
      setSelectedRun(null);
    } finally {
      setExpandedLoading(false);
    }
  }, [expandedRunId]);

  // ── File lifecycle ──────────────────────────────────────────────────

  const handleFile = useCallback(
    async (file: File) => {
      // Drop any previous preview URL.
      if (selectedFileRef.current?.previewUrl) {
        URL.revokeObjectURL(selectedFileRef.current.previewUrl);
      }
      setIsConverting(true);
      setPageError(null);
      try {
        const { base64, mime } = await fileToBase64(file);
        const previewUrl = URL.createObjectURL(file);
        setSelectedFile({ file, base64, mime, previewUrl });
        reset();
      } catch {
        setPageError('No se pudo leer el archivo.');
        setSelectedFile(null);
      } finally {
        setIsConverting(false);
      }
    },
    [reset],
  );

  const handleRemoveFile = useCallback(() => {
    if (selectedFileRef.current?.previewUrl) {
      URL.revokeObjectURL(selectedFileRef.current.previewUrl);
    }
    setSelectedFile(null);
    reset();
  }, [reset]);

  // ── Process + UI state ──────────────────────────────────────────────

  const effectiveModels = (() => {
    const combined = customId.trim() ? [...selected, customId.trim()] : selected;
    const unique = [...new Set(combined.filter(Boolean))];
    return mode === 'single' ? unique.slice(0, 1) : unique.slice(0, 4);
  })();

  const handleProcess = useCallback(async () => {
    if (!selectedFile) return;
    // Defensive: bail out before sending if payload fields look empty.
    // Catches the edge case where the dev server is serving a stale bundle
    // (state got reset on hot reload but the user already saw the loaded UI).
    if (!selectedFile.base64 || !selectedFile.mime) {
      setPageError('El archivo se carg\u00f3 pero perdi\u00f3 sus datos en un hot-reload. Volv\u00e9 a subirlo.');
      return;
    }
    await run({
      base64: selectedFile.base64,
      mime: selectedFile.mime,
      models: effectiveModels,
      prompt: prompt || undefined,
      schemaHint: effectiveSchemaHint,
    });
    await refreshHistory();
  }, [selectedFile, effectiveModels, prompt, effectiveSchemaHint, run, refreshHistory]);

  const runState: RunState = busy
    ? 'submitting'
    : error?.isBackendInitializing
      ? 'error-initializing'
      : error
        ? 'error-other'
        : 'idle';

  const hasResults = results.length > 0;
  const showingResults = hasResults && !error;
  const showInitializing = error?.isBackendInitializing ?? false;
  const showErrorToast = !!error && !error.isBackendInitializing;

  return (
    <section className="bg-surface border border-border-subtle rounded-xl shadow-card p-6">

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">

        {/* ── Left column: form ───────────────────────────────────── */}
        <div className="space-y-6">

          <Dropzone
            fileName={selectedFile?.file.name}
            fileSize={selectedFile?.file.size}
            fileMime={selectedFile?.file.type}
            filePreviewUrl={selectedFile?.previewUrl}
            loading={isConverting}
            onFile={handleFile}
            onRemove={handleRemoveFile}
          />

          <ModelMultiSelect
            mode={mode}
            selected={selected}
            customId={customId}
            onChangeMode={setMode}
            onChangeSelected={setSelected}
            onChangeCustomId={setCustomId}
          />

          <PromptSchemaEditor
            presetId={presetId}
            prompt={prompt}
            onChangePreset={setPresetId}
            onChangePrompt={setPrompt}
          />

          <RunButton
            onClick={handleProcess}
            disabled={!selectedFile || isConverting}
            state={runState}
          />

          {showInitializing && <BackendInitializingNotice />}

          {showErrorToast && error && (
            <ErrorToast
              message={friendlyErrorMessage(error.code, error.message, error.isBackendInitializing)}
              onDismiss={reset}
            />
          )}

          {pageError && (
            <ErrorToast message={pageError} onDismiss={() => setPageError(null)} />
          )}
        </div>

        {/* ── Right column: results + history ──────────────────────── */}
        <div className="space-y-6">
          {showingResults && <RunResultsTable results={results} />}
          <HistoryList
            runs={historyRuns}
            loading={historyLoading}
            onSelectRun={handleSelectRun}
            expandedRunId={expandedRunId}
            selectedRun={selectedRun}
            expandedLoading={expandedLoading}
          />
        </div>

      </div>
    </section>
  );
}
