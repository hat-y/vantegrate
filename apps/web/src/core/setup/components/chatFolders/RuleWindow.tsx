'use client';

import React, { useState } from 'react';
import type { ChatFolderAdminDto as ChatFolder } from '@vantegrate/api-types';
import { SetupField, setupInput, setupLabel } from '../ui';
import { FormWindow } from './FormWindow';
import { CHANNEL_NAMES } from './ruleText';
import type { RuleForm } from './useChatFolders';

const EMPTY: RuleForm = {
  name: '',
  folderId: '',
  channel: '',
  needsHuman: '',
  hitl: '',
  closed: '',
  priority: '0',
};

const YES_NO = [
  ['needsHuman', 'Pide una persona'],
  ['hitl', 'Una persona tomó el control'],
  ['closed', 'Cerrada'],
] as const;

export function NewRuleWindow({
  folders,
  pending,
  onClose,
  onCreate,
}: {
  /** Folders a rule may send to. */
  folders: ChatFolder[];
  pending: boolean;
  onClose: () => void;
  onCreate: (form: RuleForm) => void;
}) {
  const [form, setForm] = useState(EMPTY);
  const set = (key: keyof RuleForm) => (event: { target: { value: string } }) =>
    setForm((prev) => ({ ...prev, [key]: event.target.value }));
  return (
    <FormWindow
      title="Agregar regla"
      description="Necesita al menos un criterio. Si movés una conversación a mano, se queda ahí hasta que otra regla vuelva a coincidir."
      submit="Crear regla"
      dirty={JSON.stringify(form) !== JSON.stringify(EMPTY)}
      pending={pending}
      onClose={onClose}
      onSubmit={() => onCreate(form)}
    >
      <label className={setupLabel}>
        Nombre de la regla
        <input value={form.name} onChange={set('name')} className={setupInput} placeholder="WhatsApp → Soporte" />
      </label>
      <label className={setupLabel}>
        Carpeta destino
        <select value={form.folderId} onChange={set('folderId')} className={setupInput}>
          <option value="">Elegir…</option>
          {folders.map((f) => (
            <option key={f.id} value={f.id}>
              {f.label}
            </option>
          ))}
        </select>
      </label>
      <label className={setupLabel}>
        Canal
        <select value={form.channel} onChange={set('channel')} className={setupInput}>
          <option value="">Cualquiera</option>
          {Object.entries(CHANNEL_NAMES).map(([value, name]) => (
            <option key={value} value={value}>
              {name}
            </option>
          ))}
        </select>
      </label>
      {YES_NO.map(([key, label]) => (
        <label key={key} className={setupLabel}>
          {label}
          <select value={form[key]} onChange={set(key)} className={setupInput}>
            <option value="">Cualquiera</option>
            <option value="true">Sí</option>
            <option value="false">No</option>
          </select>
        </label>
      ))}
      <SetupField id="chat-rule-priority" label="Prioridad (número)" hint="Con un número más alto queda más arriba.">
        {(aria) => <input {...aria} value={form.priority} onChange={set('priority')} className={setupInput} type="number" />}
      </SetupField>
    </FormWindow>
  );
}
