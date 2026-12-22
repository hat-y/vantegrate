'use client';

import React from 'react';
import { KeyRound, Mail } from 'lucide-react';
import type { EmailMailboxDto, ExternalCredentialDto } from '@vantegrate/api-types';
import { purposeLabel } from '../emailMailboxes/shared';
import { setupBtn, SetupPanel, SetupPanelFacts, SetupRow, SetupRows, SetupSection } from '../ui';
import {
  CredentialIcon,
  credentialState,
  credentialType,
  formatDay,
  isChannelManaged,
  MANAGED_NOTICE,
  OPENROUTER_KEY,
  usedBy,
} from './shared';

const ROW_BUTTON = `${setupBtn} w-full sm:w-auto`;

function ActionRow({ title, detail, action }: { title: string; detail: string; action?: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0">
        <p className="text-base text-text-main [overflow-wrap:anywhere]">{title}</p>
        <p className="text-sm text-text-muted">{detail}</p>
      </div>
      {action}
    </div>
  );
}

function connectionRows(c: ExternalCredentialDto): [label: string, value: string][] {
  const connection =
    c.authType === 'header'
      ? `Encabezado ${c.headerName ?? ''}`.trim()
      : c.authType === 'basic'
        ? 'Usuario y contraseña'
        : 'Clave (Bearer)';
  const rows: [string, string | undefined][] = [
    ['Nombre', c.label],
    ['Servicio', c.provider === OPENROUTER_KEY ? 'OpenRouter' : undefined],
    ['Dirección', c.baseUrl],
    ['Cómo se conecta', connection],
    ['Usuario', c.authType === 'basic' ? c.username : undefined],
    ['Nombre interno', c.provider],
  ];
  return rows.filter((row): row is [string, string] => Boolean(row[1]));
}

export function CredentialDetail({
  credential,
  mailboxes,
  onEdit,
  onRemove,
}: {
  credential: ExternalCredentialDto;
  mailboxes: EmailMailboxDto[];
  onEdit: () => void;
  onRemove: () => void;
}) {
  const managed = isChannelManaged(credential);
  const openRouter = credential.provider === OPENROUTER_KEY;
  const basic = credential.authType === 'basic';
  const usage = mailboxes.length
    ? `${mailboxes.length} ${mailboxes.length === 1 ? 'casilla' : 'casillas'}`
    : usedBy(credential, mailboxes);

  const facts: [string, string][] = [
    ['Estado', credentialState(credential).label],
    ['Última carga', credential.updatedAt ? formatDay(credential.updatedAt) : '—'],
  ];
  // A user name is often an address too long for a fact column: it stays under «Conexión».
  if (!basic) facts.splice(1, 0, ['Termina en', credential.last4 ?? '—']);
  if (usage) facts.push(['La usa', usage]);

  const secretDetail = [
    basic ? 'Contraseña' : 'Clave',
    credential.validatedAt ? `comprobada el ${formatDay(credential.validatedAt)}` : '',
  ]
    .filter(Boolean)
    .join(', ');

  return (
    <>
      <SetupPanel
        id="credential"
        title={credential.label}
        subtitle={openRouter ? 'OpenRouter' : credentialType(credential)}
        icon={<KeyRound className="size-6 text-primary" />}
      >
        <SetupPanelFacts facts={facts} />
      </SetupPanel>

      <div className="space-y-6 [&>section:first-child]:border-t-0 [&>section:first-child]:pt-0">
        <SetupSection id="secret" layout="split" title="Clave" hint="Nadie puede volver a verla.">
          <ActionRow
            title={basic ? '••••••••' : `•••••••• ${credential.last4 ?? ''}`}
            detail={secretDetail}
            action={
              managed ? undefined : (
                <button type="button" className={ROW_BUTTON} onClick={onEdit}>
                  Editar credencial
                </button>
              )
            }
          />
        </SetupSection>

        <SetupSection
          id="connection"
          layout="split"
          title="Conexión"
          hint={
            managed
              ? undefined
              : openRouter
                ? 'La dirección es fija: la pone el servicio.'
                : 'Si cambiás algo, te pedimos la clave otra vez.'
          }
        >
          <dl className="divide-y divide-border-subtle">
            {connectionRows(credential).map(([label, value]) => (
              <div key={label} className="flex flex-col-reverse py-3 first:pt-0 last:pb-0">
                <dt className="text-sm text-text-muted">{label}</dt>
                <dd className="text-base text-text-main [overflow-wrap:anywhere]">{value}</dd>
              </div>
            ))}
          </dl>
        </SetupSection>

        {openRouter || mailboxes.length ? (
          <SetupSection
            id="usage"
            layout="split"
            title="Quién la usa"
            hint={openRouter ? 'Si la quitás, VantiOS usa la de Vantegrate.' : 'Si la quitás, dejamos de leer esa cuenta.'}
          >
            <SetupRows>
              {openRouter ? (
                <SetupRow
                  lead={<CredentialIcon />}
                  title="VantiOS"
                  detail="En todas las apps"
                />
              ) : null}
              {mailboxes.map((mailbox) => (
                <SetupRow
                  key={mailbox.id}
                  lead={
                    <span aria-hidden="true" className="grid size-8 place-items-center rounded-lg bg-primary-soft text-primary">
                      <Mail className="size-4" />
                    </span>
                  }
                  title={mailbox.name}
                  detail={`Casilla que entra a ${purposeLabel(mailbox.purpose)}`}
                  href={`/setup/administracion/correo?casilla=${encodeURIComponent(mailbox['key'])}`}
                />
              ))}
            </SetupRows>
          </SetupSection>
        ) : null}

        {managed ? (
          <SetupSection id="managed" layout="split" title="Quién la administra">
            <ActionRow title={MANAGED_NOTICE} detail="Acá no se puede editar ni quitar." />
          </SetupSection>
        ) : (
          <SetupSection id="remove" layout="split" title="Quitar" hint="Se borra la clave guardada.">
            <ActionRow
              title="Quitar esta credencial"
              detail="No hay vuelta atrás"
              action={
                <button type="button" className={`${ROW_BUTTON} text-status-danger!`} onClick={onRemove}>
                  Quitar
                </button>
              }
            />
          </SetupSection>
        )}
      </div>
    </>
  );
}
