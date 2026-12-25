'use client';

import React, { useState } from 'react';
import type { ChatFolderAdminDto as ChatFolder } from '@vantegrate/api-types';
import { SetupField, setupInput, setupLabel } from '../ui';
import { FormWindow } from './FormWindow';
import { slugifyKey } from './useChatFolders';

export function NewFolderWindow({
  pending,
  onClose,
  onCreate,
}: {
  pending: boolean;
  onClose: () => void;
  onCreate: (label: string, key: string) => void;
}) {
  const [label, setLabel] = useState('');
  const [key, setKey] = useState('');
  return (
    <FormWindow
      title="Agregar carpeta"
      description="Una cola de toda la empresa. Quien atiende filtra y mueve conversaciones."
      submit="Crear carpeta"
      dirty={Boolean(label || key)}
      pending={pending}
      onClose={onClose}
      onSubmit={() => onCreate(label, key)}
    >
      <label className={setupLabel}>
        Nombre
        <input
          value={label}
          onChange={(e) => {
            setLabel(e.target.value);
            // Follows the name until the key is typed by hand.
            if (key === slugifyKey(label)) setKey(slugifyKey(e.target.value));
          }}
          className={setupInput}
          placeholder="Ventas"
        />
      </label>
      <SetupField id="chat-folder-key" label="Clave" hint="Se completa sola a partir del nombre.">
        {(aria) => (
          <input {...aria} value={key} onChange={(e) => setKey(e.target.value)} className={`${setupInput} font-mono`} placeholder="ventas" />
        )}
      </SetupField>
    </FormWindow>
  );
}

export function RenameFolderWindow({
  folder,
  pending,
  onClose,
  onRename,
}: {
  folder: ChatFolder;
  pending: boolean;
  onClose: () => void;
  onRename: (label: string) => void;
}) {
  const [label, setLabel] = useState(folder.label);
  return (
    <FormWindow
      title={`Renombrar «${folder.label}»`}
      description="Las conversaciones y las reglas de la carpeta se quedan como están."
      submit="Guardar"
      dirty={label !== folder.label}
      pending={pending}
      onClose={onClose}
      onSubmit={() => onRename(label)}
    >
      <label className={setupLabel}>
        Nuevo nombre de carpeta
        <input value={label} onChange={(e) => setLabel(e.target.value)} className={setupInput} />
      </label>
    </FormWindow>
  );
}
