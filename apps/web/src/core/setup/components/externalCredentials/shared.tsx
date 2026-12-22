'use client';

import React from 'react';
import { useQuery } from '@tanstack/react-query';
import { KeyRound } from 'lucide-react';
import type { EmailMailboxDto, ExternalCredentialDto } from '@vantegrate/api-types';
import StatusBadge from '@/core/components/ui/StatusBadge';
import { EMAIL_MAILBOXES_QUERY_KEY, fetchEmailMailboxes } from '../../emailMailboxes/client';

export const CREDENTIALS_HREF = '/setup/administracion/credenciales-externas';
export const CREDENTIAL_PARAM = 'credencial';
export const OPENROUTER_KEY = 'openrouter';
export const MANAGED_NOTICE = 'La maneja la conexión del canal';

export const credentialHref = (provider: string) =>
  `${CREDENTIALS_HREF}?${CREDENTIAL_PARAM}=${encodeURIComponent(provider)}`;

export const isChannelManaged = (c: ExternalCredentialDto) => c.provider.startsWith('meta_cloud_');

export function credentialType(c: ExternalCredentialDto): string {
  if (isChannelManaged(c)) return 'La maneja el canal';
  if (c.authType === 'basic') return 'Usuario y contraseña';
  if (c.authType === 'header') return 'Clave en un encabezado';
  return 'Clave';
}

/** `validatedAt` is the day the key was accepted, not that it still works. */
export const credentialState = (c: ExternalCredentialDto) =>
  c.validatedAt
    ? ({ id: 'ok', label: 'Comprobada', badge: 'primary' } as const)
    : ({ id: 'unchecked', label: 'Sin comprobar', badge: 'warning' } as const);

export function CredentialState({ credential }: { credential: ExternalCredentialDto }) {
  const state = credentialState(credential);
  return <StatusBadge status={state.badge}>{state.label}</StatusBadge>;
}

const dateFormat = new Intl.DateTimeFormat('es-AR', {
  timeZone: 'America/Argentina/Buenos_Aires',
  day: 'numeric',
  month: 'long',
  year: 'numeric',
});
export const formatDay = (iso: string) => dateFormat.format(new Date(iso));

/**
 * Who uses each credential, as far as the API tells: the mailboxes that read with it. A user without
 * the mail grant gets none.
 */
export function useMailboxUsage(credentials: ExternalCredentialDto[]) {
  const mail = useQuery({
    queryKey: EMAIL_MAILBOXES_QUERY_KEY,
    queryFn: fetchEmailMailboxes,
    retry: false,
    enabled: credentials.some((c) => c.authType === 'basic'),
  });
  return {
    pending: mail.isLoading,
    mailboxesOf: (c: ExternalCredentialDto): EmailMailboxDto[] =>
      mail.data?.mailboxes.filter((mailbox) => mailbox.imap?.enabled && mailbox.imap.credential === c.provider) ?? [],
  };
}

export function usedBy(c: ExternalCredentialDto, mailboxes: EmailMailboxDto[]): string | null {
  if (isChannelManaged(c)) return 'Canales de chat';
  if (c.provider === OPENROUTER_KEY) return 'VantiOS';
  return mailboxes.length ? `Correo · ${mailboxes.map((mailbox) => mailbox.name).join(', ')}` : null;
}

export function CredentialIcon() {
  return (
    <span aria-hidden="true" className="grid size-8 shrink-0 place-items-center rounded-lg bg-primary-soft text-primary">
      <KeyRound className="size-4" />
    </span>
  );
}
