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
  const queue = useRef<File[]>([]);
  const latest = useRef<Upload>(EMPTY);
  /** The file whose answer never came: the server may hold it already. */
  const unanswered = useRef<File | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const tell = (patch: Partial<Upload>) => {
    latest.current = { ...latest.current, ...patch };
    setState(latest.current);
  };

  const send = async (files: File[], from: Upload) => {
    busy.current = true;
    // Grows while it is sent: files added meanwhile go at its end.
    queue.current = [...files];
    latest.current = from;
    tell({ running: true, missing: [], stopped: null, refused: null });
    const skip = (file: File, reason: string) =>
      tell({ done: latest.current.done + 1, skipped: [...latest.current.skipped, { name: file.name, reason }] });
    const count = () => {
      tell({ done: latest.current.done + 1, uploaded: latest.current.uploaded + 1 });
      void client.invalidateQueries({ queryKey: CASES_KEY });
    };
    for (let i = 0; i < queue.current.length && alive.current; i += 1) {
      const file = queue.current[i];
      const problem = fileProblem(file);
      if (problem) {
        skip(file, problem);
        continue;
      }
      try {
        const base64 = await base64Of(file);
        // The page may be gone by now, and whoever left was told the ones missing are not sent.
        if (!alive.current) break;
        await reviews.upload({ base64, fileName: file.name });
        count();
      } catch (err) {
        const api = err instanceof AdminApiError ? err : null;
        const reason = api?.fieldErrors['/base64'] ?? userMessage(err, 'Se cortó la conexión.');
        if (api?.code === 'LAB_CASES_FULL') {
          queue.current.slice(i).forEach((left) => skip(left, reason));
          break;
        }
        if (api?.code === 'LAB_CASE_DUPLICATE' && unanswered.current === file) {
          count();
          continue;
        }
        if (api && SKIPPED.includes(api.status)) {
          skip(file, reason);
          continue;
        }
        if (!api || api.status >= 500) unanswered.current = file;
        tell({ missing: queue.current.slice(i), stopped: reason });
        break;
      }
    }
    busy.current = false;
    tell({ running: false });
  };

  return {
    state,
    start: (files: File[]) => {
      if (files.length === 0) return;
      const left = latest.current.missing;
      if (busy.current || left.length > 0) {
        const total = latest.current.total + files.length;
        if (total > MAX_FILES) {
          tell({
            refused: `Con esos serían ${total} archivos y se pueden subir hasta ${MAX_FILES} por vez. Los que agregaste recién no se suben.`,
          });
          return;
        }
        if (!busy.current) {
          void send([...left, ...files], { ...latest.current, total });
          return;
        }
        queue.current.push(...files);
        tell({ total, refused: null });
        return;
      }
      if (files.length > MAX_FILES) {
        tell({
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

export function UploadButton({ onFiles }: { onFiles: (files: File[]) => void }) {
  return (
    <label
      className={`${setupBtnPrimary} relative cursor-pointer has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-primary`}
    >
      Subir facturas
      <input
        type="file"
        multiple
        aria-label="Subir facturas"
        accept={ACCEPTED.join(',')}
        onChange={(event) => onFiles([...(event.target.files ?? [])])}
        // The same files can be chosen again.
        onClick={(event) => {
          event.currentTarget.value = '';
        }}
        className="absolute inset-0 cursor-pointer opacity-0"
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
  const alert = refused ? (
    <p role="alert" className="text-sm font-medium text-status-danger">
      {refused}
    </p>
  ) : null;
  if (total === 0) return alert;
  return (
    <div className="space-y-2 rounded-xl border border-border-subtle bg-surface p-4 text-sm text-text-main" data-setup-box="">
      <p role="status" className="font-semibold">
        {running
          ? `Subiendo ${Math.min(done + 1, total)} de ${total}…`
          : `Se ${uploaded === 1 ? 'subió' : 'subieron'} ${uploaded} de ${total}.`}
      </p>
      {alert}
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
