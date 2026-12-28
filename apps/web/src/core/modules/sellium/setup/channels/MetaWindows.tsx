'use client';

import React, { useId, useState } from 'react';
import Link from 'next/link';
import { ChevronRight } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { EXTERNAL_CREDENTIALS_HREF } from '@/core/setup/components/emailMailboxes/shared';
import { SetupField, setupInput } from '@/core/setup/components/ui';
import { LoadFailure } from '@/core/setup/components/ui/LoadFailure';
import {
  EXTERNAL_CREDENTIALS_QUERY_KEY,
  fetchExternalCredentials,
} from '@/core/setup/externalCredentials/client';
import { ChannelForm } from './ChannelWindows';
import { KEY_FIELDS, type Channel, type ChannelKey, type CompanyKeys } from './model';

/** The stored credentials a channel may name. Asked only with the grant that may see them. */
export function useCredentials(enabled: boolean) {
  const query = useQuery({
    queryKey: EXTERNAL_CREDENTIALS_QUERY_KEY,
    queryFn: fetchExternalCredentials,
    retry: false,
    enabled,
  });
  return { all: query.data ?? [], query };
}

/** What the row of a key says. A name is known only with the grant; a value, never. */
export function credentialLabel(
  all: ReadonlyArray<{ provider: string; label: string }>,
  named: string | null | undefined,
  company: boolean,
) {
  if (named) return all.find((c) => c.provider === named)?.label ?? 'Una credencial propia';
  return company ? 'La de la empresa' : 'Sin elegir';
}

const digitsError = (value: string) => (/^\d{1,32}$/.test(value.trim()) ? undefined : 'Son solo números.');

export function MetaIdsModal({ channel, onClose }: { channel: Channel; onClose: () => void }) {
  const id = useId();
  const [accountId, setAccountId] = useState(channel.accountId ?? '');
  const [showErrors, setShowErrors] = useState(false);
  return (
    <ChannelForm
      channelId={channel.id}
      title="Número y cuenta"
      description="Los dos identificadores que Meta le da a tu número."
      dirty={accountId !== (channel.accountId ?? '')}
      onClose={onClose}
      changes={() => {
        if (digitsError(accountId)) {
          setShowErrors(true);
          return null;
        }
        return { accountId: accountId.trim() };
      }}
    >
      {(errors) => (
        <>
          <div>
            <p className="text-sm font-semibold text-text-main">Identificador del número</p>
            <p className="text-base tabular-nums text-text-main [overflow-wrap:anywhere]">{channel.externalLineId}</p>
            <p className="text-sm text-text-muted">No se puede cambiar: para otro número, creá otro canal.</p>
          </div>
          <SetupField
            id={`${id}-account`}
            label="Identificador de la cuenta de WhatsApp"
            hint="En Meta: WhatsApp, «Configuración de la API», al lado del identificador del número."
            error={errors['/accountId'] ?? (showErrors ? digitsError(accountId) : undefined)}
          >
            {(aria) => (
              <input
                {...aria}
                type="text"
                inputMode="numeric"
                autoComplete="off"
                maxLength={32}
                value={accountId}
                onChange={(e) => setAccountId(e.target.value)}
                className={`${setupInput} tabular-nums`}
              />
            )}
          </SetupField>
        </>
      )}
    </ChannelForm>
  );
}

const KEY_WINDOWS = {
  accessKey: {
    title: 'Clave de acceso',
    description: 'Con ella Vantegrate contesta desde tu número.',
    hint: 'En Meta tiene que tener los permisos whatsapp_business_messaging y whatsapp_business_management.',
  },
  appSecret: {
    title: 'Secreto de la app',
    description: 'Con él Vantegrate comprueba que los mensajes vienen de Meta.',
    hint: 'En Meta: «Configuración de la app», «Básica», «Clave secreta de la app».',
  },
};

export function MetaKeyModal({
  channel,
  field,
  channels,
  company,
  credentials,
  onClose,
}: {
  channel: Channel;
  field: ChannelKey;
  channels: Channel[];
  company: CompanyKeys;
  credentials: ReturnType<typeof useCredentials>;
  onClose: () => void;
}) {
  const id = useId();
  const member = KEY_FIELDS[field];
  const current = channel[member] ?? '';
  const [value, setValue] = useState(current);
  const [showErrors, setShowErrors] = useState(false);
  const copy = KEY_WINDOWS[field];
  // A key is one secret sent as a bearer. The company's own ones are offered as «La de la empresa».
  const options = credentials.all.filter(
    (c) =>
      c.provider === current ||
      (c.configured && c.authType === 'bearer' && !c.provider.startsWith('meta_cloud_')),
  );
  const chosen = Boolean(value) || company[field];
  const others = chosen ? channels.filter((c) => c.id !== channel.id && (c[member] ?? '') === value) : [];
  const names = new Intl.ListFormat('es-AR').format(others.map((c) => `«${c.displayName}»`));

  return (
    <ChannelForm
      channelId={channel.id}
      title={copy.title}
      description={copy.description}
      dirty={value !== current}
      onClose={onClose}
      changes={() => {
        if (!chosen) {
          setShowErrors(true);
          return null;
        }
        return { [member]: value || null };
      }}
    >
      {(errors) => (
        <>
          {credentials.query.isError ? (
            <LoadFailure
              message="No se pudieron cargar las credenciales."
              onRetry={() => void credentials.query.refetch()}
            />
          ) : null}
          <SetupField
            id={id}
            label="Credencial"
            hint="Se elige de Credenciales externas. Acá nunca se ve ni se escribe la clave."
            error={errors[`/${member}`] ?? (showErrors && !chosen ? 'Elegí una credencial.' : undefined)}
          >
            {(aria) => (
              <select {...aria} value={value} onChange={(e) => setValue(e.target.value)} className={setupInput}>
                <option value="">{company[field] ? 'La de la empresa' : 'Elegí una credencial'}</option>
                {options.map((c) => (
                  <option key={c.provider} value={c.provider}>
                    {c.label}
                  </option>
                ))}
              </select>
            )}
          </SetupField>
          {others.length > 0 ? (
            <p role="status" className="rounded-lg border border-status-info/25 bg-status-info-soft p-3 text-sm text-text-main">
              {others.length === 1 ? `También la usa ${names}` : `También la usan ${names}`}: si cambiás esa clave en
              Credenciales externas, cambia en todos.
            </p>
          ) : null}
          <p className="text-sm text-text-muted">{copy.hint}</p>
          <Link
            href={EXTERNAL_CREDENTIALS_HREF}
            className="inline-flex min-h-11 items-center gap-1 text-sm font-semibold text-primary underline decoration-panel-accent decoration-2 underline-offset-4 sm:min-h-6"
          >
            Ir a Credenciales externas
            <ChevronRight className="size-4" aria-hidden="true" />
          </Link>
        </>
      )}
    </ChannelForm>
  );
}
