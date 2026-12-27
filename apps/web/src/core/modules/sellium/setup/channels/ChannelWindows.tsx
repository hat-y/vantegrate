'use client';

import React, { useId, useState } from 'react';
import { useMutation, useQueryClient, type QueryClient } from '@tanstack/react-query';
import type { ChannelIntegrationsDto, ChannelLineDto, UpdateChannelLineRequest } from '@vantegrate/api-types';
import { useToast } from '@/core/components/ui/Toast';
import {
  DraftModal,
  SetupField,
  SetupRadio,
  setupBtn,
  setupBtnPrimary,
  setupInput,
} from '@/core/setup/components/ui';
import { CHANNELS_QUERY_KEY, ChannelApiError, channelErrorMessage, updateChannel } from '@/core/setup/channels/client';
import { RESPONDER_LABELS, type Channel, type Responder } from './model';

/** Shows the line the server answered with, then reads the list again for what hangs from it. */
export function lineChanged(client: QueryClient, line: ChannelLineDto) {
  client.setQueryData<ChannelIntegrationsDto>(CHANNELS_QUERY_KEY, (old) =>
    old
      ? {
          ...old,
          lines: old.lines.some((l) => l.id === line.id)
            ? old.lines.map((l) => (l.id === line.id ? line : l))
            : [...old.lines, line],
        }
      : old,
  );
  void client.invalidateQueries({ queryKey: CHANNELS_QUERY_KEY });
}

/** A window that changes a channel: «Cancelar» and «Guardar cambios», asking before dropping a draft. */
export function ChannelForm<T = UpdateChannelLineRequest>({
  channelId,
  send,
  title,
  description,
  dirty,
  onClose,
  changes,
  children,
}: {
  channelId: string;
  /** How the change is saved; a PATCH of the channel unless said otherwise. */
  send?: (input: T) => Promise<ChannelLineDto>;
  title: string;
  description: string;
  dirty: boolean;
  onClose: () => void;
  /** What to send; `null` keeps the window open (the form shows why). */
  changes: () => T | null;
  /** `errors` holds what the server rejected, by JSON pointer. */
  children: (errors: Record<string, string>) => React.ReactNode;
}) {
  const formId = useId();
  const { toast } = useToast();
  const client = useQueryClient();
  const save = useMutation({
    mutationFn: (input: T) =>
      send ? send(input) : updateChannel(channelId, input as UpdateChannelLineRequest),
    onSuccess: (line) => {
      lineChanged(client, line);
      toast({ title: 'Cambios guardados.', type: 'success' });
      onClose();
    },
  });
  const errors = save.error instanceof ChannelApiError ? save.error.fields : {};

  return (
    <DraftModal
      dirty={dirty && !save.isPending}
      onClose={() => {
        if (!save.isPending) onClose();
      }}
      title={title}
      description={description}
      footer={(close) => (
        <>
          <button type="button" className={setupBtn} onClick={close} disabled={save.isPending}>
            Cancelar
          </button>
          <button type="submit" form={formId} className={setupBtnPrimary} disabled={save.isPending}>
            {save.isPending ? 'Guardando…' : 'Guardar cambios'}
          </button>
        </>
      )}
    >
      <form
        id={formId}
        noValidate
        aria-label={title}
        className="space-y-4 py-1"
        onSubmit={(event) => {
          event.preventDefault();
          if (save.isPending) return;
          const input = changes();
          if (input !== null) save.mutate(input);
        }}
      >
        {children(errors)}
        {save.isError && Object.keys(errors).length === 0 ? (
          <p role="alert" className="text-sm font-semibold text-status-danger">
            {channelErrorMessage(save.error)}
          </p>
        ) : null}
      </form>
    </DraftModal>
  );
}

export function NameModal({ channel, onClose }: { channel: Channel; onClose: () => void }) {
  const id = useId();
  const [name, setName] = useState(channel.displayName);
  const [error, setError] = useState<string | undefined>();
  return (
    <ChannelForm
      channelId={channel.id}
      title="Editar canal"
      description="El nombre se ve en la lista de canales."
      dirty={name !== channel.displayName}
      onClose={onClose}
      changes={() => {
        if (!name.trim()) {
          setError('El nombre es obligatorio.');
          return null;
        }
        setError(undefined);
        return { displayName: name.trim() };
      }}
    >
      {(errors) => (
        <SetupField id={id} label="Nombre" error={error ?? errors['/displayName']}>
          {(aria) => (
            <input
              {...aria}
              type="text"
              autoComplete="off"
              maxLength={120}
              value={name}
              onChange={(e) => setName(e.target.value)}
              className={setupInput}
            />
          )}
        </SetupField>
      )}
    </ChannelForm>
  );
}

const HINTS: Record<Responder, string> = {
  assistant: 'Contesta solo y pasa el chat a una persona cuando hace falta.',
  people: 'Cada mensaje espera a que alguien lo conteste.',
};

export function ResponderModal({ channel, onClose }: { channel: Channel; onClose: () => void }) {
  const [responder, setResponder] = useState(channel.responder);
  return (
    <ChannelForm
      channelId={channel.id}
      title="Quién contesta"
      description="Vale para los mensajes que lleguen por este canal."
      dirty={responder !== channel.responder}
      onClose={onClose}
      changes={() => ({ responder })}
    >
      {(errors) => (
        <>
          <div role="radiogroup" aria-label="Quién contesta">
            {(Object.keys(RESPONDER_LABELS) as Responder[]).map((value) => (
              <SetupRadio
                key={value}
                name="responder"
                value={value}
                checked={responder === value}
                onChange={() => setResponder(value)}
                label={RESPONDER_LABELS[value]}
                hint={HINTS[value]}
              />
            ))}
          </div>
          {errors['/responder'] ? (
            <p role="alert" className="text-sm font-semibold text-status-danger">
              {errors['/responder']}
            </p>
          ) : null}
        </>
      )}
    </ChannelForm>
  );
}
