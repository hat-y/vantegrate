'use client';

import { userMessage } from '@/core/lib/errors/userError';
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { VantiosAttachmentConfigDto } from '@vantegrate/api-types';
import type { ChatAttachment } from './chatTypes';
import { deleteAttachment, uploadAttachment, validateFile } from './attachments';

export interface PendingFile {
  uid: string;
  name: string;
  size: number;
  status: 'uploading' | 'ready' | 'error';
  /** Server id once uploaded. */
  id?: string;
  /** The conversation it was uploaded to. */
  threadId?: string;
  error?: string;
}

/**
 * The files waiting in the composer. Each is checked here first (type by extension, size, how
 * many), uploaded as soon as it is chosen and listed as a chip until the message is sent.
 * `ensureThread` opens the conversation when there is none yet; files of a conversation the
 * person has left are dropped.
 */
export function useAttachments(
  config: VantiosAttachmentConfigDto | null,
  threadId: string | null,
  ensureThread: () => Promise<string>,
) {
  const [all, setFiles] = useState<PendingFile[]>([]);
  // Files of a conversation the person has left (new conversation, another one opened) are not
  // shown, counted or sent; a file still waiting for its conversation has no thread yet.
  const files = useMemo(
    () => all.filter((f) => !f.threadId || f.threadId === threadId),
    [all, threadId],
  );
  const filesRef = useRef<PendingFile[]>([]);
  const counter = useRef(0);
  // A layout effect, not a passive one: the person can remove or send a file as soon as it shows.
  useLayoutEffect(() => {
    filesRef.current = files;
  });

  const patch = useCallback((uid: string, change: Partial<PendingFile>) => {
    setFiles((prev) => prev.map((f) => (f.uid === uid ? { ...f, ...change } : f)));
  }, []);

  const upload = useCallback(
    async (uid: string, file: File) => {
      try {
        const thread = await ensureThread();
        patch(uid, { threadId: thread });
        const saved = await uploadAttachment(thread, file);
        patch(uid, { status: 'ready', id: saved.id });
      } catch (err) {
        patch(uid, {
          status: 'error',
          error: userMessage(err, 'No se pudo subir el archivo. Probá de nuevo.'),
        });
      }
    },
    [ensureThread, patch],
  );

  const add = useCallback(
    (chosen: File[]) => {
      if (!config?.enabled || chosen.length === 0) return;
      const additions: PendingFile[] = [];
      let room = config.maxFiles - filesRef.current.filter((f) => f.status !== 'error').length;
      for (const file of chosen) {
        counter.current += 1;
        const uid = `f-${counter.current}`;
        const problem =
          validateFile(file, config.maxMb) ??
          (room <= 0 ? `Podés adjuntar hasta ${config.maxFiles} archivos por mensaje.` : null);
        if (problem) {
          additions.push({ uid, name: file.name, size: file.size, status: 'error', error: problem });
          continue;
        }
        room -= 1;
        additions.push({ uid, name: file.name, size: file.size, status: 'uploading' });
        void upload(uid, file);
      }
      setFiles((prev) => [...prev, ...additions]);
    },
    [config, upload],
  );

  const remove = useCallback((uid: string) => {
    const gone = filesRef.current.find((f) => f.uid === uid);
    setFiles((prev) => prev.filter((f) => f.uid !== uid));
    if (gone?.id) void deleteAttachment(gone.id);
  }, []);

  /** The files go with the message now: forget the chips without deleting anything. */
  const take = useCallback((): ChatAttachment[] => {
    const ready = filesRef.current
      .filter((f) => f.status === 'ready' && f.id)
      .map((f) => ({ id: f.id as string, name: f.name, sizeBytes: f.size }));
    setFiles((prev) => prev.filter((f) => f.status === 'uploading'));
    return ready;
  }, []);

  return {
    files,
    add,
    remove,
    take,
    uploading: files.some((f) => f.status === 'uploading'),
  };
}
