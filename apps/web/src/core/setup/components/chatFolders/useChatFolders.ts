'use client';

import { useState, useTransition } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { CHAT_FOLDERS_KEY } from '../../queryKeys';
import type { ChatFolderAdminDto as ChatFolder, ChatFolderRuleDto as ChatFolderRule } from '@vantegrate/api-types';
import { useToast } from '@/core/components/ui/Toast';
import { userMessage } from '@/core/lib/errors/userError';

export function slugifyKey(label: string): string {
  return label
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '')
    .slice(0, 40);
}

export interface RuleForm {
  name: string;
  folderId: string;
  channel: string;
  needsHuman: string;
  hitl: string;
  closed: string;
  priority: string;
}

const bySortOrder = (a: ChatFolder, b: ChatFolder) => a.sortOrder - b.sortOrder;

/**
 * Rust problem adaptation puts the detail in `message` and the title in
 * `error`; the human text is `message ?? error`.
 */
async function problemText(res: Response, fallback: string): Promise<string> {
  const body = (await res.json().catch(() => ({}))) as { message?: string; error?: string };
  return userMessage(body.message ?? body.error, fallback);
}

const send = (url: string, method: string, body?: unknown) =>
  fetch(url, {
    method,
    ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  });

/** Folders and rules of the chat console and every change to them; `done` runs only when one was saved. */
export function useChatFolders(initial: { folders: ChatFolder[]; rules: ChatFolderRule[]; unfiledCount: number }) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [folders, setFolders] = useState(initial.folders);
  const [rules, setRules] = useState(initial.rules);
  const [unfiledCount, setUnfiledCount] = useState(initial.unfiledCount);
  const [pending, startTransition] = useTransition();

  const fail = (title: string) => toast({ title, type: 'error' });
  // The summaries count chats per folder.
  const changed = () => void queryClient.invalidateQueries({ queryKey: CHAT_FOLDERS_KEY });
  const succeed = (title: string) => {
    changed();
    toast({ title, type: 'success' });
  };
  // A write answers without the chat count, so the one already on screen is kept.
  const merge = (changed: ChatFolder[]) =>
    setFolders((prev) => prev.map((f) => ({ ...f, ...changed.find((c) => c.id === f.id) })).sort(bySortOrder));

  /** A change that never reached the server says so; the form keeps what was typed. */
  function runChange(failure: string, work: () => Promise<void>) {
    startTransition(async () => {
      try {
        await work();
      } catch {
        fail(failure);
      }
    });
  }

  function createFolder(rawLabel: string, rawKey: string, done: () => void) {
    const label = rawLabel.trim();
    if (!label) {
      fail('Ingresá un nombre de carpeta');
      return;
    }
    const key = (rawKey.trim() || slugifyKey(label)).slice(0, 64);
    runChange('No se pudo crear la carpeta. Intentá de nuevo.', async () => {
      const res = await send('/api/setup/chat-folders', 'POST', { key, label });
      if (!res.ok) {
        fail(await problemText(res, 'No se pudo crear la carpeta'));
        return;
      }
      const folder = (await res.json()) as ChatFolder;
      setFolders((prev) => [...prev, { conversationCount: 0, ...folder }].sort(bySortOrder));
      succeed('Carpeta creada');
      done();
    });
  }

  function renameFolder(id: string, rawLabel: string, done: () => void) {
    const label = rawLabel.trim();
    if (!label) {
      fail('El nombre no puede estar vacío');
      return;
    }
    runChange('No se pudo renombrar la carpeta. Intentá de nuevo.', async () => {
      const res = await send(`/api/setup/chat-folders/${id}`, 'PATCH', { label });
      if (!res.ok) {
        fail(await problemText(res, 'No se pudo renombrar la carpeta'));
        return;
      }
      merge([(await res.json()) as ChatFolder]);
      succeed('Carpeta actualizada');
      done();
    });
  }

  function archiveFolder(id: string, archived: boolean) {
    const chats = folders.find((f) => f.id === id)?.conversationCount;
    runChange('No se pudo actualizar la carpeta. Intentá de nuevo.', async () => {
      const res = await send(`/api/setup/chat-folders/${id}`, 'PATCH', { archived });
      if (!res.ok) {
        fail(await problemText(res, 'No se pudo actualizar la carpeta'));
        return;
      }
      const folder = (await res.json()) as ChatFolder;
      // Archiving sends the folder's chats to none; restoring does not bring them back.
      if (archived && chats !== undefined) {
        setUnfiledCount((count) => count + chats);
        merge([{ ...folder, conversationCount: 0 }]);
      } else {
        merge([folder]);
      }
      succeed(archived ? 'Carpeta archivada · chats en Sin carpeta' : 'Carpeta restaurada');
    });
  }

  function moveFolder(id: string, direction: 'up' | 'down') {
    const sorted = [...folders].sort(bySortOrder);
    const index = sorted.findIndex((f) => f.id === id);
    const swapWith = direction === 'up' ? index - 1 : index + 1;
    if (index < 0 || swapWith < 0 || swapWith >= sorted.length) return;
    const a = sorted[index];
    const b = sorted[swapWith];
    runChange('No se pudo reordenar. Intentá de nuevo.', async () => {
      const [resA, resB] = await Promise.all([
        send(`/api/setup/chat-folders/${a.id}`, 'PATCH', { sortOrder: b.sortOrder }),
        send(`/api/setup/chat-folders/${b.id}`, 'PATCH', { sortOrder: a.sortOrder }),
      ]);
      if (!resA.ok || !resB.ok) {
        fail('No se pudo reordenar');
        return;
      }
      merge([(await resA.json()) as ChatFolder, (await resB.json()) as ChatFolder]);
      changed();
    });
  }

  function createRule(form: RuleForm, done: () => void) {
    if (!form.name.trim() || !form.folderId) {
      fail('Nombre y carpeta destino son obligatorios');
      return;
    }
    const body: Record<string, unknown> = {
      name: form.name.trim(),
      folderId: form.folderId,
      priority: Number(form.priority) || 0,
    };
    if (form.channel) body.matchChannel = form.channel;
    if (form.needsHuman) body.matchNeedsHuman = form.needsHuman === 'true';
    if (form.hitl) body.matchIsHitl = form.hitl === 'true';
    if (form.closed) body.matchIsClosed = form.closed === 'true';

    runChange('No se pudo crear la regla. Intentá de nuevo.', async () => {
      const res = await send('/api/setup/chat-folder-rules', 'POST', body);
      if (!res.ok) {
        fail(await problemText(res, 'No se pudo crear la regla'));
        return;
      }
      const rule = (await res.json()) as ChatFolderRule;
      setRules((prev) => [rule, ...prev]);
      succeed('Regla creada');
      done();
    });
  }

  function deleteRule(id: string) {
    runChange('No se pudo eliminar la regla. Intentá de nuevo.', async () => {
      const res = await send(`/api/setup/chat-folder-rules/${id}`, 'DELETE');
      if (!res.ok && res.status !== 204) {
        fail(await problemText(res, 'No se pudo eliminar la regla'));
        return;
      }
      setRules((prev) => prev.filter((r) => r.id !== id));
      succeed('Regla eliminada');
    });
  }

  return {
    folders,
    rules,
    unfiledCount,
    pending,
    createFolder,
    renameFolder,
    archiveFolder,
    moveFolder,
    createRule,
    deleteRule,
  };
}
