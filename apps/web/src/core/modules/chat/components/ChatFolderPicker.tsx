'use client';

/**
 * ChatFolderPicker — the folders on a phone: one control beside the count that opens a sheet to
 * choose one and, for who may, to create, rename, order and delete. The computer keeps the chips.
 */

import { useState } from 'react';
import { ArrowDown, ArrowUp, Check, ChevronDown, Pencil, Plus } from 'lucide-react';
import Modal from '@/core/components/ui/Modal';
import type { ChatFolder } from '@/core/modules/chat/lib/chatClient';
import type { FolderFilter } from '@/core/modules/chat/lib/conversationFilterMatch';

const ROW =
  'flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-lg px-2 text-left text-base text-text-main hover:bg-surface-alt';
const ICON =
  'inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-text-muted hover:bg-surface-alt disabled:opacity-40';
const BUTTON =
  'inline-flex min-h-11 items-center justify-center gap-1 rounded-lg border border-border-strong px-3 text-sm font-semibold text-text-main hover:bg-surface-alt disabled:opacity-50';
const PRIMARY =
  'inline-flex min-h-11 items-center justify-center rounded-lg border border-primary bg-primary px-3 text-sm font-semibold text-surface disabled:opacity-50';
const INPUT = 'min-h-11 w-full rounded-lg border border-border-strong bg-surface px-3 text-base text-text-main';

export interface ChatFolderPickerProps {
  /** In the order they are shown. */
  folders: ChatFolder[];
  unfiled: number;
  /** The counts could not be loaded: they are «—», never the ones of another view. */
  countsUnknown?: boolean;
  /** One folder, `none`, `any`, `all`, or several of them comma separated. */
  current: FolderFilter;
  canManage: boolean;
  pending: boolean;
  error: string | null;
  creating: boolean;
  newLabel: string;
  renamingId: string | null;
  renameLabel: string;
  onSelect: (folder: FolderFilter) => void;
  onCreating: (on: boolean) => void;
  onNewLabel: (label: string) => void;
  onCreate: () => void;
  onRenaming: (folderId: string | null) => void;
  onRenameLabel: (label: string) => void;
  onRename: () => void;
  onDelete: (folderId: string) => void;
  onMove: (folderId: string, step: -1 | 1) => void;
}

export default function ChatFolderPicker(props: ChatFolderPickerProps) {
  const [open, setOpen] = useState(false);
  const { folders, current, canManage, renamingId } = props;
  const chosen = current.split(',');
  const nameOf = (value: string) =>
    value === 'none'
      ? 'Sin carpeta'
      : value === 'any'
        ? 'En alguna'
        : folders.find((f) => String(f.id) === value)?.label;
  const currentName = chosen.map(nameOf).filter(Boolean).join(', ') || 'Todas';

  function close() {
    setOpen(false);
    props.onCreating(false);
    props.onRenaming(null);
  }

  const choice = (value: FolderFilter, label: string) => (
    <button
      type="button"
      aria-pressed={chosen.includes(value)}
      onClick={() => {
        props.onSelect(value);
        close();
      }}
      className={`${ROW} ${chosen.includes(value) ? 'bg-primary-soft font-semibold' : ''}`}
    >
      <Check className={`h-4 w-4 shrink-0 ${chosen.includes(value) ? '' : 'invisible'}`} aria-hidden />
      <span className="min-w-0 break-words">{label}</span>
    </button>
  );

  return (
    <>
      <button
        type="button"
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
        className="inline-flex h-11 min-w-0 flex-1 items-center justify-between gap-1 rounded-lg border border-border-strong bg-surface px-2 text-xs font-semibold text-text-main"
      >
        <span className="truncate">Carpeta: {currentName}</span>
        <ChevronDown className="h-4 w-4 shrink-0" aria-hidden />
      </button>
      <Modal
        open={open}
        onClose={close}
        title="Carpetas"
        description="Elegí qué conversaciones ver."
        size="sm"
        mobileSheet
      >
        <ul className="flex flex-col gap-1">
          <li className="flex">{choice('all', 'Todas')}</li>
          <li className="flex">{choice('none', `Sin carpeta · ${props.countsUnknown ? '—' : props.unfiled}`)}</li>
          {folders.map((f, index) => {
            const id = String(f.id);
            return renamingId === id ? (
              <li key={id} className="flex flex-col gap-2 rounded-lg border border-border-subtle p-2">
                <input
                  autoFocus
                  aria-label="Nuevo nombre de carpeta"
                  value={props.renameLabel}
                  onChange={(e) => props.onRenameLabel(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      props.onRename();
                    }
                  }}
                  className={INPUT}
                />
                <div className="flex flex-wrap justify-between gap-2">
                  <button type="button" onClick={() => props.onDelete(id)} className={`${BUTTON} text-status-danger`}>
                    Eliminar carpeta
                  </button>
                  <span className="flex gap-2">
                    <button type="button" onClick={() => props.onRenaming(null)} className={BUTTON}>
                      Cancelar
                    </button>
                    <button type="button" disabled={props.pending} onClick={props.onRename} className={PRIMARY}>
                      Guardar
                    </button>
                  </span>
                </div>
              </li>
            ) : (
              <li key={id} className="flex items-center">
                {choice(id, `${f.label} · ${props.countsUnknown ? '—' : (f.conversationCount ?? 0)}`)}
                {canManage ? (
                  <>
                    <button
                      type="button"
                      aria-label={`Subir ${f.label}`}
                      disabled={index === 0 || props.pending}
                      onClick={() => props.onMove(id, -1)}
                      className={ICON}
                    >
                      <ArrowUp className="h-4 w-4" aria-hidden />
                    </button>
                    <button
                      type="button"
                      aria-label={`Bajar ${f.label}`}
                      disabled={index === folders.length - 1 || props.pending}
                      onClick={() => props.onMove(id, 1)}
                      className={ICON}
                    >
                      <ArrowDown className="h-4 w-4" aria-hidden />
                    </button>
                    <button type="button" aria-label={`Editar ${f.label}`} onClick={() => props.onRenaming(id)} className={ICON}>
                      <Pencil className="h-4 w-4" aria-hidden />
                    </button>
                  </>
                ) : null}
              </li>
            );
          })}
        </ul>
        {props.error ? (
          <p role="alert" className="mt-2 text-sm text-status-danger">
            {props.error}
          </p>
        ) : null}
        {canManage ? (
          props.creating ? (
            <div className="mt-3 flex flex-col gap-2">
              <input
                autoFocus
                aria-label="Nombre de la carpeta"
                placeholder="Nombre de la carpeta"
                value={props.newLabel}
                onChange={(e) => props.onNewLabel(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    props.onCreate();
                  }
                }}
                className={INPUT}
              />
              <div className="flex justify-end gap-2">
                <button type="button" onClick={() => props.onCreating(false)} className={BUTTON}>
                  Cancelar
                </button>
                <button type="button" disabled={props.pending} onClick={props.onCreate} className={PRIMARY}>
                  Crear
                </button>
              </div>
            </div>
          ) : (
            <button type="button" onClick={() => props.onCreating(true)} className={`${BUTTON} mt-3 w-full`}>
              <Plus className="h-4 w-4" aria-hidden />
              Nueva carpeta
            </button>
          )
        ) : null}
      </Modal>
    </>
  );
}
