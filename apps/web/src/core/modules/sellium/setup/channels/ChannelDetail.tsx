'use client';

import React, { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Plug, Trash2 } from 'lucide-react';
import { ConfirmDialog } from '@/core/components/ui/ConfirmDialog';
import StatusBadge from '@/core/components/ui/StatusBadge';
import { useToast } from '@/core/components/ui/Toast';
import { readableSite } from '@/core/setup/channels/sites';
import {
  SetupColumns,
  SetupGroup,
  SetupPageHeader,
  SetupValueRow,
  setupBtn,
} from '@/core/setup/components/ui';
import {
  CHANNELS_QUERY_KEY,
  channelErrorMessage,
  connectByHand,
  runChannelOperation,
  updateChannel,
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
  isWeb,
  isWhatsApp,
  missingForWhatsApp,
  responderLabel,
  typeLabel,
  type Channel,
  type CompanyKeys,
} from './model';
import { ManualModal, OperationModal } from './TestWindows';
import { useChannelSites } from './useSites';
import { ColorModal, DomainsModal, InstallModal, Snippet, WebCheckModal } from './WebWindows';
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
  | 'name'
  | 'check'
  | 'sites'
  | 'install'
  | 'color';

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
  const { toast } = useToast();
  const web = isWeb(channel);
  const whatsApp = isWhatsApp(channel);
  // A web chat names no credential.
  const credentials = useCredentials(canUseKeys && whatsApp);
  const sitesQuery = useChannelSites(channel.id, web);
  const sites = sitesQuery.data?.sites;
  const current = channelState(channel);
  const state = CHANNEL_STATES[current];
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
  const turnOn = useMutation({
    mutationFn: () => updateChannel(channel.id, { isActive: true }),
    onSuccess: (line) => {
      lineChanged(client, line);
      toast({ title: 'Canal conectado.', type: 'success' });
    },
    onError: (err: unknown) => toast({ title: channelErrorMessage(err), type: 'error' }),
  });
  const reconnect = () => {
    if (!turnOn.isPending) turnOn.mutate();
  };
  const openSites = () => {
    if (sites) setOpen('sites');
    else void sitesQuery.refetch();
  };
  const sitesValue = sites
    ? sites.map(readableSite).join(', ') || 'Sin cargar'
    : sitesQuery.isError
      ? 'No se pudieron cargar'
      : 'Cargando…';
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
        sites={sites ?? []}
        onAddSite={openSites}
        onTurnOn={turnOn.isPending ? undefined : reconnect}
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
          hint={
            whatsApp ? 'Cómo está la conexión con WhatsApp.' : web ? 'Cómo está el chat en tu sitio.' : 'Cómo está el canal.'
          }
        >
          <SetupValueRow
            label="Conexión"
            onClick={
              web && sites ? () => setOpen('check') : whatsApp && canUseKeys ? () => run('test') : undefined
            }
          >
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
        {web ? (
          <>
            <SetupGroup id="channel-where" title="Dónde aparece" hint="En qué sitios se puede usar el chat.">
              <SetupValueRow label="Sitios autorizados" onClick={openSites}>
                {sitesValue}
              </SetupValueRow>
            </SetupGroup>
            <SetupGroup id="channel-code" title="Código para tu sitio" hint="Se pega una sola vez y el chat aparece.">
              <Snippet channel={channel} />
              <SetupValueRow label="Cómo instalarlo" onClick={() => setOpen('install')}>
                Ver los pasos
              </SetupValueRow>
            </SetupGroup>
            <SetupGroup id="channel-look" title="Cómo se ve" hint="El color del chat en tu sitio.">
              <SetupValueRow label="Color" onClick={() => setOpen('color')}>
                {channel.accentColor ? (
                  <span className="inline-flex items-center gap-2">
                    <span
                      aria-hidden="true"
                      className="size-4 rounded-full border border-border-subtle"
                      style={{ background: channel.accentColor }}
                    />
                    {channel.accentColor}
                  </span>
                ) : (
                  'El de Vantegrate'
                )}
              </SetupValueRow>
            </SetupGroup>
          </>
        ) : null}
        <SetupGroup id="channel-responder" title="Quién contesta" hint="Quién le responde a tus clientes.">
          <SetupValueRow label="Responde" onClick={whatsApp || web ? () => setOpen('responder') : undefined}>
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
          {whatsApp || web ? null : <SetupValueRow label="Tipo">{typeLabel(channel)}</SetupValueRow>}
        </SetupGroup>
        {web && current === 'off' ? (
          <button type="button" className={`${setupBtn} max-sm:w-full`} onClick={reconnect} disabled={turnOn.isPending}>
            <Plug className="size-4" aria-hidden="true" />
            {turnOn.isPending ? 'Conectando…' : 'Conectar canal'}
          </button>
        ) : null}
        {(whatsApp || web) && current !== 'off' ? (
          <div className="space-y-2">
            <button
              type="button"
              className={`${setupBtn} text-status-danger hover:bg-status-danger-soft max-sm:w-full`}
              onClick={onDisconnect}
              disabled={(whatsApp && !canUseKeys) || disconnecting}
            >
              <Trash2 className="size-4" aria-hidden="true" />
              {disconnecting ? 'Desconectando…' : 'Desconectar canal'}
            </button>
            <p className="text-sm text-text-muted">
              {web ? 'Las conversaciones se conservan.' : 'Las conversaciones y las claves se conservan.'}
            </p>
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
      {open === 'check' && sites ? (
        <WebCheckModal
          channel={channel}
          sites={sites}
          onRetry={() =>
            Promise.all([sitesQuery.refetch(), client.invalidateQueries({ queryKey: CHANNELS_QUERY_KEY })])
          }
          onClose={close}
        />
      ) : null}
      {open === 'sites' && sites ? <DomainsModal channel={channel} saved={sites} onClose={close} /> : null}
      {open === 'install' ? <InstallModal channel={channel} onClose={close} /> : null}
      {open === 'color' ? <ColorModal channel={channel} onClose={close} /> : null}
    </div>
  );
}
