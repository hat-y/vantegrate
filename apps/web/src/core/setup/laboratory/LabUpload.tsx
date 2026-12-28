'use client';

import React, { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { userMessage } from '@/core/lib/errors/userError';
import { AdminApiError } from '@/core/modules/vantios/setup/adminClient';
import { setupBtn, setupBtnPrimary } from '@/core/setup/components/ui';
import { CASES_KEY, reviews } from './api';
import { ACCEPTED, base64Of, fileProblem } from './document';

export const MAX_FILES = 50;
/** Refusals of one file: the others go on. */
const SKIPPED = [400, 409, 413, 415, 422];

export type Upload = {
  running: boolean;
  total: number;
  /** Files already answered, uploaded or not. */
  done: number;
  uploaded: number;
  skipped: { name: string; reason: string }[];
  /** Left unsent when the upload stopped. */
  missing: File[];
  stopped: string | null;
  refused: string | null;
};

const EMPTY: Upload = {
  running: false,
  total: 0,
  done: 0,
  uploaded: 0,
  skipped: [],
  missing: [],
  stopped: null,
  refused: null,
};

/** Files uploaded one request after another; it lives in the page, so changing tab does not cut it. */
export function useUpload() {
  const client = useQueryClient();
  const [state, setState] = useState<Upload>(EMPTY);
  const busy = useRef(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const send = async (files: File[], from: Upload) => {
    busy.current = true;
    let now: Upload = { ...from, running: true, missing: [], stopped: null };
    const tell = (patch: Partial<Upload>) => {
      now = { ...now, ...patch };
      setState(now);
    };
    const skip = (file: File, reason: string) =>
      tell({ done: now.done + 1, skipped: [...now.skipped, { name: file.name, reason }] });
    tell({});
    for (let i = 0; i < files.length && alive.current; i += 1) {
      const file = files[i];
      const problem = fileProblem(file);
      if (problem) {
        skip(file, problem);
        continue;
      }
      try {
        await reviews.upload({ base64: await base64Of(file), fileName: file.name });
        tell({ done: now.done + 1, uploaded: now.uploaded + 1 });
        void client.invalidateQueries({ queryKey: CASES_KEY });
      } catch (err) {
        const api = err instanceof AdminApiError ? err : null;
        const reason = api?.fieldErrors['/base64'] ?? userMessage(err, 'Se cortó la conexión.');
        if (api?.code === 'LAB_CASES_FULL') {
          files.slice(i).forEach((left) => skip(left, reason));
          break;
        }
        if (api && SKIPPED.includes(api.status)) {
          skip(file, reason);
          continue;
        }
        tell({ missing: files.slice(i), stopped: reason });
        break;
      }
    }
    busy.current = false;
    tell({ running: false });
  };

  return {
    state,
    start: (files: File[]) => {
      if (busy.current || files.length === 0) return;
      if (files.length > MAX_FILES) {
        setState({
          ...EMPTY,
          refused: `Elegiste ${files.length} archivos y se pueden subir hasta ${MAX_FILES} por vez. No se subió ninguno.`,
        });
        return;
      }
      void send(files, { ...EMPTY, total: files.length });
    },
    retry: () => {
      if (!busy.current) void send(state.missing, state);
    },
  };
}

export function UploadButton({ disabled, onFiles }: { disabled: boolean; onFiles: (files: File[]) => void }) {
  return (
    <label
      className={`${setupBtnPrimary} relative cursor-pointer has-[:disabled]:cursor-not-allowed has-[:disabled]:opacity-60 has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-primary`}
    >
      Subir facturas
      <input
        type="file"
        multiple
        aria-label="Subir facturas"
        accept={ACCEPTED.join(',')}
        disabled={disabled}
        onChange={(event) => onFiles([...(event.target.files ?? [])])}
        // The same files can be chosen again.
        onClick={(event) => {
          event.currentTarget.value = '';
        }}
        className="absolute inset-0 cursor-pointer opacity-0 disabled:cursor-not-allowed"
      />
    </label>
  );
}

/** Files can also be dropped anywhere on the page, unless a window is open over it. */
export function useDropped(enabled: boolean, onFiles: (files: File[]) => void) {
  const latest = useRef(onFiles);
  React.useLayoutEffect(() => {
    latest.current = onFiles;
  });
  useEffect(() => {
    if (!enabled) return;
    const carriesFiles = (event: DragEvent) => !!event.dataTransfer?.types?.includes('Files');
    const over = (event: DragEvent) => {
      // Without this the browser opens the file and leaves the page.
      if (carriesFiles(event)) event.preventDefault();
    };
    const drop = (event: DragEvent) => {
      if (!carriesFiles(event)) return;
      event.preventDefault();
      if (!document.querySelector('[role="dialog"]')) latest.current([...event.dataTransfer!.files]);
    };
    window.addEventListener('dragover', over);
    window.addEventListener('drop', drop);
    return () => {
      window.removeEventListener('dragover', over);
      window.removeEventListener('drop', drop);
    };
  }, [enabled]);
}

export function UploadStatus({ upload, onRetry }: { upload: Upload; onRetry: () => void }) {
  const { running, total, done, uploaded, skipped, missing, stopped, refused } = upload;
  if (refused) {
    return (
      <p role="alert" className="text-sm font-medium text-status-danger">
        {refused}
      </p>
    );
  }
  if (total === 0) return null;
  return (
    <div className="space-y-2 rounded-xl border border-border-subtle bg-surface p-4 text-sm text-text-main" data-setup-box="">
      <p role="status" className="font-semibold">
        {running
          ? `Subiendo ${Math.min(done + 1, total)} de ${total}…`
          : `Se ${uploaded === 1 && total === 1 ? 'subió' : 'subieron'} ${uploaded} de ${total}.`}
      </p>
      {stopped ? (
        <>
          <p role="alert" className="font-medium text-status-danger">{`${stopped} Faltan ${missing.length}.`}</p>
          <button type="button" className={setupBtn} onClick={onRetry}>
            Reintentar
          </button>
        </>
      ) : null}
      {skipped.length > 0 ? (
        <>
          <p className="text-text-muted">No se subieron:</p>
          <ul aria-label="No se subieron" className="space-y-1">
            {skipped.map((one, index) => (
              <li key={`${index}-${one.name}`} className="[overflow-wrap:anywhere]">{`${one.name}: ${one.reason}`}</li>
            ))}
          </ul>
        </>
      ) : null}
    </div>
  );
}
