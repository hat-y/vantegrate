'use client';

import React from 'react';
import { Archive, ArchiveRestore, ChevronDown, ChevronUp, Pencil } from 'lucide-react';
import type { ChatFolderAdminDto as ChatFolder, ChatFolderRuleDto as ChatFolderRule } from '@vantegrate/api-types';
import { CellText, SetupRowMenu, SetupSection } from '../ui';
import { ListBox, ListRow } from './ListBox';

export function FolderList({
  folders,
  rules,
  canWrite,
  pending,
  onAdd,
  onRename,
  onMove,
  onArchive,
}: {
  folders: ChatFolder[];
  rules: ChatFolderRule[];
  canWrite: boolean;
  pending: boolean;
  onAdd: () => void;
  onRename: (folder: ChatFolder) => void;
  onMove: (id: string, direction: 'up' | 'down') => void;
  onArchive: (folder: ChatFolder) => void;
}) {
  const sorted = [...folders].sort((a, b) => a.sortOrder - b.sortOrder);
  return (
    <SetupSection id="carpetas" title="Carpetas" hint="Para ordenar los chats.">
      <ListBox
        empty={sorted.length === 0 ? 'Todavía no hay carpetas.' : undefined}
        add={canWrite ? { label: 'Agregar carpeta', onClick: onAdd } : undefined}
      >
        {sorted.map((f, index) => (
          <ListRow
            key={f.id}
            label={`Carpeta ${f.label}`}
            muted={Boolean(f.archivedAt)}
            title={<CellText text={f.label} />}
            detail={
              rules.some((r) => r.folderId === f.id)
                ? undefined
                : 'Sin reglas: solo entran las conversaciones que se mueven a mano.'
            }
            aside={[
              typeof f.conversationCount === 'number'
                ? `${f.conversationCount} ${f.conversationCount === 1 ? 'chat' : 'chats'}`
                : '',
              f.archivedAt ? 'archivada' : '',
            ]
              .filter(Boolean)
              .join(' · ')}
            menu={
              canWrite ? (
                <SetupRowMenu
                  label={f.label}
                  items={[
                    { label: 'Renombrar', icon: Pencil, disabled: pending, onSelect: () => onRename(f) },
                    { label: 'Subir', icon: ChevronUp, disabled: pending || index === 0, onSelect: () => onMove(f.id, 'up') },
                    {
                      label: 'Bajar',
                      icon: ChevronDown,
                      disabled: pending || index === sorted.length - 1,
                      onSelect: () => onMove(f.id, 'down'),
                    },
                    f.archivedAt
                      ? { label: 'Restaurar', icon: ArchiveRestore, disabled: pending, onSelect: () => onArchive(f) }
                      : { label: 'Archivar', icon: Archive, danger: true, disabled: pending, onSelect: () => onArchive(f) },
                  ]}
                />
              ) : null
            }
          />
        ))}
      </ListBox>
    </SetupSection>
  );
}
