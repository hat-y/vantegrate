'use client';

import React from 'react';
import { Trash2 } from 'lucide-react';
import type { ChatFolderAdminDto as ChatFolder, ChatFolderRuleDto as ChatFolderRule } from '@vantegrate/api-types';
import { SetupRowMenu, SetupSection } from '../ui';
import { ListBox, ListRow } from './ListBox';
import { describeRule } from './ruleText';

export function RuleList({
  folders,
  rules,
  canWrite,
  pending,
  onAdd,
  onDelete,
}: {
  folders: ChatFolder[];
  rules: ChatFolderRule[];
  canWrite: boolean;
  pending: boolean;
  onAdd: () => void;
  onDelete: (rule: ChatFolderRule) => void;
}) {
  // The order the server applies them in: the first that matches wins.
  const sorted = [...rules].sort((a, b) => b.priority - a.priority || b.id.localeCompare(a.id));
  const folderOf = (rule: ChatFolderRule) => folders.find((f) => f.id === rule.folderId);
  return (
    <SetupSection id="reglas" title="Reglas" hint="Si coinciden dos, vale la de más arriba.">
      <ListBox
        empty={
          sorted.length === 0
            ? 'Todavía no hay reglas. Las conversaciones quedan en «Sin carpeta» hasta que alguien las mueva.'
            : undefined
        }
        add={canWrite ? { label: 'Agregar regla', onClick: onAdd } : undefined}
      >
        {sorted.map((r) => (
          <ListRow
            key={r.id}
            label={`Regla ${r.name}`}
            title={<span className="[overflow-wrap:anywhere]">{r.name}</span>}
            detail={`${describeRule(r)} Prioridad ${r.priority}${r.enabled ? '' : ' · desactivada'}${
              folderOf(r)?.archivedAt ? ' · no se aplica: la carpeta está archivada' : ''
            }`}
            aside={folderOf(r)?.label ?? r.folderId}
            menu={
              canWrite ? (
                <SetupRowMenu
                  label={r.name}
                  items={[
                    { label: 'Eliminar', icon: Trash2, danger: true, disabled: pending, onSelect: () => onDelete(r) },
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
