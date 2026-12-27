'use client';

import React, { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Trash2 } from 'lucide-react';
import { ConfirmDialog } from '@/core/components/ui/ConfirmDialog';
import StatusBadge from '@/core/components/ui/StatusBadge';
import {
  SetupColumns,
  SetupGroup,
  SetupPageHeader,
  SetupValueRow,
  setupBtn,
} from '@/core/setup/components/ui';
import {
  CHANNELS_QUERY_KEY,
  connectByHand,
  runChannelOperation,
  type ChannelOperation,
} from '@/core/setup/channels/client';
import { MetaIdsModal, MetaKeyModal, credentialLabel, useCredentials } from './MetaWindows';
import { NameModal, ResponderModal, lineChanged } from './ChannelWindows';
import { MessagesAside } from './MessagesAside';
import {
  ASSISTANT_HREF,
  CHANNELS_HREF,
  CHANNEL_STATES,
  channelState,
  isWhatsApp,
  missingForWhatsApp,
  responderLabel,
  typeLabel,
  type Channel,
  type CompanyKeys,
} from './model';
import { ManualModal, OperationModal } from './TestWindows';
import { TopPanel } from './TopPanel';

type ChannelWindow =
  | 'operation'
  | 'confirmConnect'
  | 'confirmManual'
  | 'manual'
  | 'ids'
  | 'accessKey'
  | 'appSecret'
  | 'responder'
  | 'name';

/** Said before anything that points the number here. */
const OTHER_SYSTEM = 'Si otro sistema usa este número, va a dejar de recibir sus mensajes.';

/** The page of one channel. Its settings are changed in windows. */
export function ChannelDetail({
  channel,
  channels,
  company,
  canUseKeys,
  canReadMessages,
  disconnecting,
  onDisconnect,
}: {
  channel: Channel;
  channels: Channel[];
  company: CompanyKeys;
  canUseKeys: boolean;
  canReadMessages: boolean;
  disconnecting: boolean;
  onDisconnect: () => void;
}) {
  const client = useQueryClient();
  const [open, setOpen] = useState<ChannelWindow | null>(null);
  const credentials = useCredentials(canUseKeys);
  const current = channelState(channel);
  const state = CHANNEL_STATES[current];
  const whatsApp = isWhatsApp(channel);
  const connection = current === 'rejected' ? 'Meta rechazó la clave' : state.label;

  // The answers are kept by the page, not by the window, and reach the list even if it is left.
  const operation = useMutation({
    mutationFn: (op: Exclude<ChannelOperation, 'disconnect'>) => runChannelOperation(channel.id, op),
    onSuccess: (result) => lineChanged(client, result.line),
    onError: () => void client.invalidateQueries({ queryKey: CHANNELS_QUERY_KEY }),
  });
  // `gcTime: 0`: the verification word is not kept once its window closes.
  const manual = useMutation({
    mutationFn: () => connectByHand(channel.id),
    gcTime: 0,
    onSuccess: (result) => lineChanged(client, result.line),
    onError: () => void client.invalidateQueries({ queryKey: CHANNELS_QUERY_KEY }),
  });
  const run = (op: Exclude<ChannelOperation, 'disconnect'>) => {
    setOpen('operation');
    if (!operation.isPending) operation.mutate(op);
  };
  const connect = () => {
    const missing = missingForWhatsApp(channel, company)[0];
    setOpen(missing ? missing.window : 'confirmConnect');
  };
  const byHand = () => {
    setOpen('manual');
    if (!manual.isPending) manual.mutate();
  };
  const close = () => {
    setOpen(null);
    manual.reset();
  };
  const keyRow = (field: 'accessKey' | 'appSecret') => (canUseKeys ? () => setOpen(field) : undefined);

  return (
    <div className="space-y-5">
      <SetupPageHeader
        crumbs={[
          { label: 'Configuración', href: '/setup' },
          { label: 'Sellium' },
          { label: 'Canales', href: CHANNELS_HREF },
          { label: channel.displayName },
        ]}
        title={channel.displayName}
        badge={<StatusBadge status={state.status}>{state.label}</StatusBadge>}
      />
      <TopPanel
        channel={channel}
        company={company}
        canUseKeys={canUseKeys && !operation.isPending}
        onConnect={connect}
        onChangeKey={() => setOpen('accessKey')}
        onTest={() => run('test')}
      />

      <SetupColumns aside={<MessagesAside channel={channel} canRead={canReadMessages} />}>
        <SetupGroup
          id="channel-state"
          title="Estado"
          hint={whatsApp ? 'Cómo está la conexión con WhatsApp.' : 'Cómo está el canal.'}
        >
          <SetupValueRow label="Conexión" onClick={whatsApp && canUseKeys ? () => run('test') : undefined}>
            {connection}
          </SetupValueRow>
        </SetupGroup>
        {whatsApp ? (
          <SetupGroup id="channel-meta" title="Conexión con Meta" hint="El número y las claves de tu app de Meta.">
            <SetupValueRow label="Identificador del número" onClick={() => setOpen('ids')}>
              {channel.externalLineId}
            </SetupValueRow>
            <SetupValueRow label="Cuenta de WhatsApp" onClick={() => setOpen('ids')}>
              {channel.accountId || 'Sin cargar'}
            </SetupValueRow>
            <SetupValueRow label="Clave de acceso" onClick={keyRow('accessKey')}>
              {credentialLabel(credentials.all, channel.accessTokenCredential, company.accessKey)}
            </SetupValueRow>
            <SetupValueRow label="Secreto de la app" onClick={keyRow('appSecret')}>
              {credentialLabel(credentials.all, channel.appSecretCredential, company.appSecret)}
            </SetupValueRow>
            {canUseKeys ? null : (
              <p className="py-3 text-sm text-text-muted">
                Para cambiar las claves, conectar, probar o desconectar necesitás permiso sobre las credenciales
                externas.
              </p>
            )}
          </SetupGroup>
        ) : null}
        <SetupGroup id="channel-responder" title="Quién contesta" hint="Quién le responde a tus clientes.">
          <SetupValueRow label="Responde" onClick={whatsApp ? () => setOpen('responder') : undefined}>
            {responderLabel(channel)}
          </SetupValueRow>
          <SetupValueRow label="Asistente del chat" href={ASSISTANT_HREF}>
            Ver ajustes
          </SetupValueRow>
        </SetupGroup>
        <SetupGroup id="channel-data" title="Datos del canal" hint="Cómo se llama.">
          <SetupValueRow label="Nombre" onClick={() => setOpen('name')}>
            {channel.displayName}
          </SetupValueRow>
          {whatsApp ? null : <SetupValueRow label="Tipo">{typeLabel(channel)}</SetupValueRow>}
        </SetupGroup>
        {whatsApp && current !== 'off' ? (
          <div className="space-y-2">
            <button
              type="button"
              className={`${setupBtn} text-status-danger hover:bg-status-danger-soft max-sm:w-full`}
              onClick={onDisconnect}
              disabled={!canUseKeys || disconnecting}
            >
              <Trash2 className="size-4" aria-hidden="true" />
              {disconnecting ? 'Desconectando…' : 'Desconectar canal'}
            </button>
            <p className="text-sm text-text-muted">Las conversaciones y las claves se conservan.</p>
          </div>
        ) : null}
      </SetupColumns>

      <ConfirmDialog
        open={open === 'confirmConnect'}
        onClose={close}
        onCancel={close}
        onConfirm={() => run('connect')}
        title={`Conectar «${channel.displayName}»`}
        description="Antes de conectar."
        message={OTHER_SYSTEM}
        confirmLabel="Conectar"
        cancelLabel="Cancelar"
      />
      <ConfirmDialog
        open={open === 'confirmManual'}
        onClose={close}
        onCancel={close}
        onConfirm={byHand}
        title="Conectarlo a mano"
        description="Antes de conectar."
        message={OTHER_SYSTEM}
        confirmLabel="Continuar"
        cancelLabel="Cancelar"
      />
      {open === 'operation' && operation.variables ? (
        <OperationModal
          channel={channel}
          operation={operation.variables}
          pending={operation.isPending}
          result={operation.data}
          error={operation.error}
          onRetry={() => run('test')}
          onManual={() => setOpen('confirmManual')}
          onClose={close}
        />
      ) : null}
      {open === 'manual' ? (
        <ManualModal pending={manual.isPending} data={manual.data} error={manual.error} onClose={close} />
      ) : null}
      {open === 'ids' ? <MetaIdsModal channel={channel} onClose={close} /> : null}
      {open === 'accessKey' || open === 'appSecret' ? (
        canUseKeys ? (
          <MetaKeyModal
            key={open}
            channel={channel}
            field={open}
            channels={channels}
            company={company}
            credentials={credentials}
            onClose={close}
          />
        ) : null
      ) : null}
      {open === 'responder' ? <ResponderModal channel={channel} onClose={close} /> : null}
      {open === 'name' ? <NameModal channel={channel} onClose={close} /> : null}
    </div>
  );
}
