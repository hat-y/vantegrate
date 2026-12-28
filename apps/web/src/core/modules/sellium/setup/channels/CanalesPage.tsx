'use client';

import React, { useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { MessagesSquare, Plus } from 'lucide-react';
import { ConfirmDialog } from '@/core/components/ui/ConfirmDialog';
import Modal from '@/core/components/ui/Modal';
import { useToast } from '@/core/components/ui/Toast';
import { setupBtn, setupBtnPrimary, SetupEmpty, SetupPageHeader } from '@/core/setup/components/ui';
import {
  CHANNELS_QUERY_KEY,
  ChannelApiError,
  channelErrorMessage,
  fetchChannels,
  runChannelOperation,
  updateChannel,
} from '@/core/setup/channels/client';
import { ChannelDetail } from './ChannelDetail';
import { ChannelList } from './ChannelList';
import { CreateChannelModal } from './CreateChannelModal';
import { lineChanged } from './ChannelWindows';
import { companyKeys, isWeb, withFigures, type Channel } from './model';
import { reasonText } from './TestWindows';

const CHANNEL_PARAM = 'canal';

/** As tall as the list it stands for, so nothing moves when the data arrives. */
function ListSkeleton() {
  return (
    <div
      aria-busy="true"
      data-setup-box=""
      className="animate-pulse divide-y divide-border-subtle overflow-hidden rounded-xl border border-border-subtle bg-surface"
    >
      <span className="sr-only">Cargando canales…</span>
      <div className="h-32 sm:h-16" />
      <div className="h-12 bg-surface-alt max-sm:hidden" />
      {[0, 1, 2].map((row) => (
        <div key={row} className="h-20 sm:h-14" />
      ))}
      <div className="h-12" />
    </div>
  );
}

/**
 * Setup → Sellium → Canales: the ways customers write, and with `?canal=` the page of one. Governed
 * by `tool.sellium-channels:execute`; anything that uses a key also needs the external credentials
 * grant (`canUseKeys`), and the texts of the messages the console's (`canReadMessages`). The server
 * asks again for all of them.
 */
export function CanalesPage({
  canUseKeys = false,
  canReadMessages = false,
}: {
  canUseKeys?: boolean;
  canReadMessages?: boolean;
}) {
  const { toast } = useToast();
  const client = useQueryClient();
  const router = useRouter();
  const pathname = usePathname() ?? '';
  const selectedId = useSearchParams()?.get(CHANNEL_PARAM) ?? null;
  const openChannel = (id: string) =>
    router.push(`${pathname}?${CHANNEL_PARAM}=${encodeURIComponent(id)}`, { scroll: false });
  const [creating, setCreating] = useState(false);
  const [removing, setRemoving] = useState<Channel | null>(null);
  /** What was left undone in Meta by the last disconnection. */
  const [leftover, setLeftover] = useState<string | null>(null);

  const query = useQuery({ queryKey: CHANNELS_QUERY_KEY, queryFn: fetchChannels, retry: false });
  const forbidden = query.error instanceof ChannelApiError && query.error.status === 403;
  const channels = (query.data?.lines ?? []).map((line) => withFigures(line, query.data!.figures));
  const company = companyKeys(query.data?.credentials ?? []);
  const selected = selectedId ? (channels.find((c) => c.id === selectedId) ?? null) : null;

  const disconnect = useMutation({
    // A web chat has nothing to undo in Meta: it is only turned off.
    mutationFn: async (channel: Channel) =>
      isWeb(channel)
        ? { line: await updateChannel(channel.id, { isActive: false }), steps: [] }
        : runChannelOperation(channel.id, 'disconnect'),
    onSuccess: ({ line, steps }) => {
      lineChanged(client, line);
      const address = steps.find((s) => s.step === 'address');
      if (address?.result === 'failed') {
        setLeftover(
          address.reason === 'unconfirmed'
            ? 'El canal quedó desconectado y no recibe ni contesta. No pudimos confirmar que Meta haya dejado de mandar sus mensajes a Vantegrate.'
            : `El canal quedó desconectado y no recibe ni contesta, pero no pudimos quitar la dirección en Meta. ${reasonText(address.reason)}`,
        );
      } else {
        toast({ title: 'Canal desconectado.', type: 'success' });
      }
    },
    onError: (err: unknown) => {
      void client.invalidateQueries({ queryKey: CHANNELS_QUERY_KEY });
      toast({ title: channelErrorMessage(err), type: 'error' });
    },
  });

  const windows = (
    <>
      <ConfirmDialog
        open={removing !== null}
        onClose={() => setRemoving(null)}
        onCancel={() => setRemoving(null)}
        onConfirm={() => {
          if (removing && !disconnect.isPending) disconnect.mutate(removing);
          setRemoving(null);
        }}
        title={`Desconectar «${removing?.displayName ?? ''}»`}
        description="El canal deja de recibir mensajes."
        message={
          removing && isWeb(removing)
            ? `El chat deja de aparecer en tu sitio. «${removing.displayName}» queda en la lista como «Desconectado» y lo podés volver a conectar. Las conversaciones se conservan.`
            : `El canal «${removing?.displayName ?? ''}» deja de recibir y enviar. Queda en la lista como «Desconectado» y lo podés volver a conectar. Las conversaciones y las claves se conservan.`
        }
        confirmLabel="Desconectar"
        cancelLabel="Cancelar"
        destructive
      />
      {leftover ? (
        <Modal
          open
          onClose={() => setLeftover(null)}
          size="sm"
          title="Canal desconectado"
          description="Quedó algo sin hacer en Meta."
          footer={
            <div className="flex justify-end">
              <button type="button" className={setupBtn} onClick={() => setLeftover(null)}>
                Listo
              </button>
            </div>
          }
        >
          <p className="py-1 text-sm text-text-main">{leftover}</p>
        </Modal>
      ) : null}
    </>
  );

  if (selected) {
    return (
      <>
        <ChannelDetail
          key={selected.id}
          channel={selected}
          channels={channels}
          company={company}
          canUseKeys={canUseKeys}
          canReadMessages={canReadMessages}
          disconnecting={disconnect.isPending && disconnect.variables?.id === selected.id}
          onDisconnect={() => setRemoving(selected)}
        />
        {windows}
      </>
    );
  }

  const newButton = (className: string) => (
    <button type="button" className={className} onClick={() => setCreating(true)}>
      <Plus className="size-4" aria-hidden="true" />
      Nuevo canal
    </button>
  );

  return (
    <div className="space-y-5">
      <SetupPageHeader
        crumbs={[{ label: 'Configuración', href: '/setup' }, { label: 'Sellium' }, { label: 'Canales' }]}
        title="Canales"
        description="Por dónde te escriben tus clientes."
        actions={channels.length > 0 ? newButton(setupBtnPrimary) : undefined}
      />

      {selectedId && query.isSuccess ? (
        <p
          role="status"
          className="rounded-lg border border-status-info bg-status-info-soft px-3 py-2.5 text-sm font-semibold text-status-info"
        >
          No encontramos ese canal. Elegí otro de la lista.
        </p>
      ) : null}

      {query.isPending ? (
        <ListSkeleton />
      ) : forbidden ? (
        <p role="alert" className="rounded-xl border border-border-subtle bg-surface p-5 text-sm text-text-main">
          No tenés permiso para administrar los canales. Pedile acceso a quien gestione tu organización.
        </p>
      ) : query.isError && !query.data ? (
        <div
          role="alert"
          className="rounded-xl border border-status-danger/40 bg-status-danger-soft p-5 text-sm text-status-danger"
        >
          <p>No se pudieron cargar los canales.</p>
          <button type="button" className={`${setupBtnPrimary} mt-3`} onClick={() => void query.refetch()}>
            Reintentar
          </button>
        </div>
      ) : channels.length === 0 ? (
        <SetupEmpty
          icon={MessagesSquare}
          title="Todavía no hay canales"
          description="Conectá WhatsApp o sumá un chat a tu sitio: lo que te escriban entra a Sellium."
          action={newButton(setupBtn)}
        />
      ) : (
        <ChannelList channels={channels} canUseKeys={canUseKeys} onOpen={openChannel} onRemove={setRemoving} />
      )}

      {creating ? (
        <CreateChannelModal
          needsKeys={!canUseKeys && company.appSecret}
          onClose={() => setCreating(false)}
          onCreated={(created) => {
            openChannel(created.id);
            setCreating(false);
            toast({ title: 'Canal creado.', type: 'success' });
          }}
        />
      ) : null}
      {windows}
    </div>
  );
}
