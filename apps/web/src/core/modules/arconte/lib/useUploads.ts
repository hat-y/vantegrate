'use client';

/**
 * Upload queue of the Mesa de entrada: one request per file (own progress and own verdict), a
 * small pool of concurrent requests, and the follow-up of every accepted file until Arconte
 * finishes reading it (the inbox polling feeds `onDocuments`).
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { userMessage } from '@/core/lib/errors/userError';
import { UPLOAD_MAX_BYTES, uploadDocument } from './client';
import type { ArconteDocument } from './contract';
import { formatSize } from './format';

export type UploadState =
  /** The bytes are on their way. */
  | 'uploading'
  /** Accepted by the API: Arconte is reading it. */
  | 'reading'
  /** Read: it left `processing` for `review` or `validated`. */
  | 'done'
  /** Read, but the reading failed (document in `error`). */
  | 'failed'
  /** Refused (reason from the API, or the size limit before sending). */
  | 'rejected';

export interface UploadItem {
  id: number;
  batch: number;
  name: string;
  size: number;
  progress: number;
  state: UploadState;
  /** Spanish reason of a rejection or of a failed reading. */
  reason?: string;
  documentId?: string;
  /** Spanish status label the document reached (`Revisión`, `Validado`). */
  reached?: string;
}

export interface UploadNotice {
  title: string;
  description: string;
  type: 'success' | 'error' | 'info';
}

const CONCURRENCY = 3;

function plural(n: number, one: string, many: string): string {
  return n === 1 ? one : many;
}

/** The toast after the verdicts of a batch (mockup copy). */
export function verdictNotice(items: UploadItem[]): UploadNotice {
  const accepted = items.filter((i) => i.state !== 'rejected').length;
  const rejected = items.length - accepted;
  if (accepted === 0) {
    const first = items[0];
    return {
      title: plural(rejected, 'Se rechazó el archivo', `Se rechazaron los ${rejected} archivos`),
      description: `${first.name}: ${first.reason ?? ''}`,
      type: 'error',
    };
  }
  const head = plural(accepted, 'Se aceptó 1 archivo', `Se aceptaron ${accepted} archivos`);
  const tail = rejected ? ` y ${plural(rejected, 'se rechazó 1', `se rechazaron ${rejected}`)}` : '';
  return {
    title: head + tail,
    description: 'Arconte está leyendo los documentos: aparecen arriba de la tabla en Procesando.',
    type: rejected ? 'info' : 'success',
  };
}

/** The toast when every accepted file of a batch has been read. */
export function readNotice(items: UploadItem[]): UploadNotice {
  const read = items.filter((i) => i.state === 'done' || i.state === 'failed');
  const failed = read.filter((i) => i.state === 'failed').length;
  const reached = (label: string) => read.filter((i) => i.reached === label).length;
  const parts = [
    reached('Validado') ? `${reached('Validado')} en Validado` : '',
    reached('Revisión') ? `${reached('Revisión')} en Revisión` : '',
    failed ? `${failed} con error de lectura` : '',
  ].filter(Boolean);
  return {
    title:
      read.length === 1
        ? 'Arconte terminó de leer el documento'
        : `Arconte terminó de leer ${read.length} documentos`,
    description: `${parts.join(' y ')}.`,
    type: failed || reached('Revisión') ? 'info' : 'success',
  };
}

export function useUploads(opts: {
  /** A file was accepted: the list should be refreshed. */
  onAccepted: (documentId: string) => void;
  notify: (n: UploadNotice) => void;
}) {
  const { onAccepted, notify } = opts;
  const [items, setItems] = useState<UploadItem[]>([]);
  const itemsRef = useRef<UploadItem[]>([]);
  const seq = useRef(0);
  const batchSeq = useRef(0);
  const announced = useRef(new Set<number>());

  useEffect(() => {
    itemsRef.current = items;
  }, [items]);

  const patch = useCallback((id: number, change: Partial<UploadItem>) => {
    setItems((prev) => prev.map((i) => (i.id === id ? { ...i, ...change } : i)));
    itemsRef.current = itemsRef.current.map((i) => (i.id === id ? { ...i, ...change } : i));
  }, []);

  const addFiles = useCallback(
    (files: File[]) => {
      if (!files.length) return;
      const batch = ++batchSeq.current;
      const fresh: UploadItem[] = files.map((f) => ({
        id: ++seq.current,
        batch,
        name: f.name,
        size: f.size,
        progress: 0,
        state: 'uploading',
      }));
      itemsRef.current = [...fresh, ...itemsRef.current];
      setItems(itemsRef.current);

      let pending = files.length;
      const verdicts: UploadItem[] = [];
      const settle = (item: UploadItem) => {
        verdicts.push(item);
        pending -= 1;
        if (pending === 0) notify(verdictNotice(fresh.map((f) => verdicts.find((v) => v.id === f.id) ?? f)));
      };

      const queue = fresh.map((item, i) => ({ item, file: files[i] }));
      const worker = async () => {
        for (let next = queue.shift(); next; next = queue.shift()) {
          const { item, file } = next;
          if (file.size > UPLOAD_MAX_BYTES) {
            const reason = `El archivo pesa más de 4 MB (${formatSize(file.size)}). Subilo con menor resolución.`;
            patch(item.id, { state: 'rejected', progress: 100, reason });
            settle({ ...item, state: 'rejected', reason });
            continue;
          }
          try {
            const verdict = await uploadDocument(file, (progress) => patch(item.id, { progress }));
            if (verdict.accepted && verdict.documentId) {
              patch(item.id, { state: 'reading', progress: 100, documentId: verdict.documentId });
              settle({ ...item, state: 'reading' });
              onAccepted(verdict.documentId);
            } else {
              const reason = userMessage(verdict.reason, 'No se pudo subir el archivo.');
              patch(item.id, { state: 'rejected', progress: 100, reason });
              settle({ ...item, state: 'rejected', reason });
            }
          } catch (err) {
            const reason = userMessage(err, 'No se pudo subir el archivo. Intentá de nuevo.');
            patch(item.id, { state: 'rejected', progress: 100, reason });
            settle({ ...item, state: 'rejected', reason });
          }
        }
      };
      const workers = Math.min(CONCURRENCY, queue.length);
      for (let w = 0; w < workers; w += 1) void worker();
    },
    [notify, onAccepted, patch],
  );

  /** Called with every fresh list: the accepted files whose document left `processing` are done. */
  const onDocuments = useCallback(
    (docs: ArconteDocument[]) => {
      const byId = new Map(docs.map((d) => [d.id, d]));
      const touched = new Set<number>();
      for (const item of itemsRef.current) {
        if (item.state !== 'reading' || !item.documentId) continue;
        const doc = byId.get(item.documentId);
        if (!doc || doc.status === 'processing') continue;
        if (doc.status === 'error') {
          patch(item.id, {
            state: 'failed',
            reason: userMessage(doc.errorMessage, 'Arconte no pudo leer el documento.'),
          });
        } else {
          patch(item.id, {
            state: 'done',
            reached: doc.status === 'validated' ? 'Validado' : doc.status === 'review' ? 'Revisión' : doc.status,
          });
        }
        touched.add(item.batch);
      }
      for (const batch of touched) {
        const mine = itemsRef.current.filter((i) => i.batch === batch && i.state !== 'rejected');
        const finished = mine.every((i) => i.state === 'done' || i.state === 'failed');
        if (finished && mine.length && !announced.current.has(batch)) {
          announced.current.add(batch);
          notify(readNotice(mine));
        }
      }
    },
    [notify, patch],
  );

  return { items, addFiles, onDocuments };
}
