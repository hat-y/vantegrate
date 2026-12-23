'use client';

/**
 * Setup → Sellium → Carpetas y reglas
 * Org-wide folder CRUD + simple auto-rules (core setup chrome). The chat console is one, the
 * Sellium one; Arconte lists it too, so nothing here is Arconte-specific. Writing needs
 * `tool.chat-folders:execute` besides `setup:manage`: without it (or while `/me` is unknown) the
 * page is read-only.
 */

import React, { useState } from 'react';
import { Info } from 'lucide-react';
import type {
  ChatFolderAdminDto as ChatFolder,
  ChatFolderRuleDto as ChatFolderRule,
} from '@vantegrate/api-types';
import { useEffectivePermissions } from '@/core/auth/useEffectivePermissions';
import { useConfirm } from '@/core/components/ui/ConfirmDialog';
import { userMessage } from '@/core/lib/errors/userError';
import { CHAT_FOLDERS_GRANT } from '@/core/setup/permissions/featureCatalog';
import { FolderChatsBox } from './chatFolders/FolderChatsBox';
import { FolderList } from './chatFolders/FolderList';
import { NewFolderWindow, RenameFolderWindow } from './chatFolders/FolderWindows';
import { RuleList } from './chatFolders/RuleList';
import { NewRuleWindow } from './chatFolders/RuleWindow';
import { useChatFolders } from './chatFolders/useChatFolders';
import { SetupColumns, SetupPageHeader } from './ui';
import { LoadFailure } from './ui/LoadFailure';

export interface ChatFoldersPageProps {
  initialFolders: ChatFolder[];
  initialRules: ChatFolderRule[];
  unfiledCount?: number;
  initialError?: string | null;
}

type OpenWindow = { kind: 'folder' } | { kind: 'rename'; folder: ChatFolder } | { kind: 'rule' } | null;

export function ChatFoldersPage({
  initialFolders,
  initialRules,
  unfiledCount = 0,
  initialError = null,
}: ChatFoldersPageProps) {
  const { showConfirm, dialog } = useConfirm();
  const chat = useChatFolders({ folders: initialFolders, rules: initialRules, unfiledCount });
  const { permissions, error: permissionsError } = useEffectivePermissions();
  const canWrite = !permissionsError && permissions.has(CHAT_FOLDERS_GRANT);
  const [openWindow, setOpenWindow] = useState<OpenWindow>(null);
  const close = () => setOpenWindow(null);

  async function askArchiveFolder(folder: ChatFolder) {
    const ok = await showConfirm({
      title: `Archivar la carpeta «${folder.label}»`,
      description: 'Las conversaciones de la carpeta pasan a «Sin carpeta».',
      message:
        'Las conversaciones de esta carpeta pasan a «Sin carpeta». Podés restaurar la carpeta después, pero las conversaciones no vuelven solas.',
      confirmLabel: 'Sí, archivar',
      cancelLabel: 'Cancelar',
      destructive: true,
    });
    if (ok) chat.archiveFolder(folder.id, true);
  }

  async function askDeleteRule(rule: ChatFolderRule) {
    const ok = await showConfirm({
      title: `Eliminar la regla «${rule.name}»`,
      description: 'La regla deja de acomodar conversaciones nuevas.',
      message:
        'La regla deja de acomodar conversaciones nuevas. Las que ya están en una carpeta se quedan donde están.',
      confirmLabel: 'Sí, eliminar',
      cancelLabel: 'Cancelar',
      destructive: true,
    });
    if (ok) chat.deleteRule(rule.id);
  }

  const lists = (
    <>
      <FolderList
        folders={chat.folders}
        rules={chat.rules}
        canWrite={canWrite}
        pending={chat.pending}
        onAdd={() => setOpenWindow({ kind: 'folder' })}
        onRename={(folder) => setOpenWindow({ kind: 'rename', folder })}
        onMove={chat.moveFolder}
        onArchive={(folder) =>
          folder.archivedAt ? chat.archiveFolder(folder.id, false) : void askArchiveFolder(folder)
        }
      />
      <RuleList
        folders={chat.folders}
        rules={chat.rules}
        canWrite={canWrite}
        pending={chat.pending}
        onAdd={() => setOpenWindow({ kind: 'rule' })}
        onDelete={(rule) => void askDeleteRule(rule)}
      />
    </>
  );

  return (
    <div className="space-y-5">
      <SetupPageHeader
        crumbs={[
          { label: 'Configuración', href: '/setup' },
          { label: 'Sellium' },
          { label: 'Carpetas y reglas' },
        ]}
        title="Carpetas y reglas"
        description="Dónde va cada conversación."
      />
      {initialError ? (
        <LoadFailure
          message={userMessage(initialError, 'No se pudieron cargar las carpetas y reglas.')}
          onRetry={() => window.location.reload()}
        />
      ) : null}
      {canWrite ? null : (
        <div
          role="note"
          className="flex items-start gap-2 rounded-xl border border-status-info/30 bg-status-info-soft p-3 text-sm text-status-info"
        >
          <Info className="mt-0.5 size-4 flex-none" aria-hidden="true" />
          {permissionsError ? (
            <span>
              Solo lectura por ahora: no pudimos comprobar qué podés cambiar.{' '}
              <button type="button" className="underline underline-offset-4" onClick={() => window.location.reload()}>
                Reintentar
              </button>
            </span>
          ) : (
            <span>
              Solo lectura. Podés ver las carpetas y las reglas; cambiarlas lo hace quien administra
              las carpetas del chat.
            </span>
          )}
        </div>
      )}

      {initialError ? null : chat.folders.length > 0 || chat.unfiledCount > 0 ? (
        <SetupColumns aside={<FolderChatsBox folders={chat.folders} unfiledCount={chat.unfiledCount} />}>
          {lists}
        </SetupColumns>
      ) : (
        <div className="space-y-5">{lists}</div>
      )}

      {openWindow?.kind === 'folder' ? (
        <NewFolderWindow
          pending={chat.pending}
          onClose={close}
          onCreate={(label, key) => chat.createFolder(label, key, close)}
        />
      ) : null}
      {openWindow?.kind === 'rename' ? (
        <RenameFolderWindow
          folder={openWindow.folder}
          pending={chat.pending}
          onClose={close}
          onRename={(label) => chat.renameFolder(openWindow.folder.id, label, close)}
        />
      ) : null}
      {openWindow?.kind === 'rule' ? (
        <NewRuleWindow
          folders={chat.folders.filter((f) => !f.archivedAt)}
          pending={chat.pending}
          onClose={close}
          onCreate={(form) => chat.createRule(form, close)}
        />
      ) : null}
      {dialog}
    </div>
  );
}
