'use client';

import React, { useId, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { ChannelLineDto, CreateChannelLineRequest } from '@vantegrate/api-types';
import { DraftModal, SetupField, setupBtn, setupBtnPrimary, setupInput } from '@/core/setup/components/ui';
import { ChannelApiError, channelErrorMessage, createChannel } from '@/core/setup/channels/client';
import { lineChanged } from './ChannelWindows';

const SOON = ['Email', 'Instagram', 'TikTok'];

export function CreateChannelModal({
  needsKeys,
  onClose,
  onCreated,
}: {
  /** A new channel would receive with the company's keys, and this person may not use them. */
  needsKeys: boolean;
  onClose: () => void;
  onCreated: (created: ChannelLineDto) => void;
}) {
  const formId = useId();
  const client = useQueryClient();
  const [name, setName] = useState('');
  const [phoneId, setPhoneId] = useState('');
  const [type, setType] = useState<'Whatsapp' | 'Web'>('Whatsapp');
  const web = type === 'Web';
  // A web chat holds no key: the channels grant is enough for it.
  const blocked = needsKeys && !web;
  const [missing, setMissing] = useState<{ name?: string; phoneId?: string }>({});
  const create = useMutation({
    mutationFn: () =>
      createChannel(
        // The server takes the name only for a web chat: it makes the key itself.
        (web
          ? { channel: type, displayName: name.trim() }
          : { channel: type, displayName: name.trim(), externalLineId: phoneId.trim() }) as CreateChannelLineRequest,
      ),
    onSuccess: (line) => {
      lineChanged(client, line);
      onCreated(line);
    },
  });
  const error = create.error instanceof ChannelApiError ? create.error : null;
  const duplicate = error?.code === 'DUPLICATE_CHANNEL_LINE';
  const nameError = missing.name ?? error?.fields['/displayName'];
  const phoneError =
    missing.phoneId ?? (duplicate ? channelErrorMessage(error) : error?.fields['/externalLineId']);

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (blocked || create.isPending) return;
    const next = {
      name: name.trim() ? undefined : 'El nombre es obligatorio.',
      phoneId: web || /^\d{1,100}$/.test(phoneId.trim()) ? undefined : 'Son solo números.',
    };
    setMissing(next);
    if (!next.name && !next.phoneId) create.mutate();
  };

  return (
    <DraftModal
      dirty={(Boolean(name || phoneId) || web) && !create.isPending}
      onClose={() => {
        if (!create.isPending) onClose();
      }}
      title="Nuevo canal"
      description="Un lugar por donde tus clientes te escriben."
      footer={(close) => (
        <>
          <button type="button" className={setupBtn} onClick={close} disabled={create.isPending}>
            Cancelar
          </button>
          <button type="submit" form={formId} className={setupBtnPrimary} disabled={blocked || create.isPending}>
            {create.isPending ? 'Creando…' : 'Crear canal'}
          </button>
        </>
      )}
    >
      <form id={formId} onSubmit={submit} noValidate className="space-y-4 py-1">
        {blocked ? (
          <p role="status" className="rounded-lg border border-status-info/25 bg-status-info-soft p-3 text-sm text-text-main">
            Un canal nuevo empezaría a recibir con las claves de la empresa: para crearlo necesitás permiso sobre las
            credenciales externas.
          </p>
        ) : null}
        <SetupField id={`${formId}-name`} label="Nombre" error={nameError}>
          {(aria) => (
            <input
              {...aria}
              type="text"
              autoComplete="off"
              maxLength={120}
              value={name}
              placeholder="Ej.: Ventas Rosario"
              onChange={(e) => setName(e.target.value)}
              className={setupInput}
            />
          )}
        </SetupField>
        <SetupField id={`${formId}-type`} label="Tipo">
          {(aria) => (
            <select
              {...aria}
              value={type}
              onChange={(e) => setType(e.target.value as 'Whatsapp' | 'Web')}
              className={setupInput}
            >
              <option value="Whatsapp">WhatsApp</option>
              <option value="Web">Chat web</option>
              {SOON.map((label) => (
                <option key={label} disabled>
                  {label} (próximamente)
                </option>
              ))}
            </select>
          )}
        </SetupField>
        {web ? null : (
          <SetupField
            id={`${formId}-phone`}
            label="Identificador del número"
            hint="En Meta: WhatsApp, «Configuración de la API», debajo del número."
            error={phoneError}
          >
            {(aria) => (
              <input
                {...aria}
                type="text"
                inputMode="numeric"
                autoComplete="off"
                maxLength={100}
                value={phoneId}
                onChange={(e) => setPhoneId(e.target.value)}
                className={`${setupInput} tabular-nums`}
              />
            )}
          </SetupField>
        )}
        {create.isError && !nameError && !phoneError ? (
          <p role="alert" className="text-sm font-semibold text-status-danger">
            {channelErrorMessage(create.error)}
          </p>
        ) : null}
      </form>
    </DraftModal>
  );
}
