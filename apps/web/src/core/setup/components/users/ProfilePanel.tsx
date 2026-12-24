'use client';

import React from 'react';
import type { AssignableUser } from '@vantegrate/api-types';
import { Avatar } from '@/core/components/ui/Avatar';
import { lastSignInWords } from '@/core/account/when';
import { userStateLabel } from '../../users/access';
import { SetupPageHeader, SetupPanelColumns, SetupPanelFacts, setupPanelBtn, setupPanelBtnMain } from '../ui';

export function firstName(user: Pick<AssignableUser, 'displayName' | 'email'>): string {
  return user.displayName.trim().split(/\s+/)[0] || user.email;
}

const SINCE = new Intl.DateTimeFormat('es-AR', {
  month: 'long',
  year: 'numeric',
  timeZone: 'America/Argentina/Buenos_Aires',
});

function since(iso: string): string {
  const text = SINCE.format(new Date(iso));
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** The navy block of the user detail: who the person is, the actions on their data and the facts. */
export function ProfilePanel({
  user,
  assigned,
  pendingEmail,
  busy,
  onEdit,
  onChangeEmail,
  onLoginAs,
  onChangePhoto,
}: {
  user: AssignableUser;
  /** What they hold, in words; `null` when it could not be loaded. */
  assigned: string | null;
  /** An email change was requested in this visit and is waiting for the new address to confirm it. */
  pendingEmail: string | null;
  busy: boolean;
  onEdit: () => void;
  onChangeEmail: () => void;
  /** Present only when «Ver como» may be offered for this person. */
  onLoginAs?: () => void;
  /** Present only when the viewer may change other people's photos. */
  onChangePhoto?: () => void;
}) {
  const facts: [string, React.ReactNode][] = [];
  if (user.jobTitle) facts.push(['Cargo', user.jobTitle]);
  if (user.phone) {
    // Two numbers in one field have no single number to call.
    const callable = !user.phone.includes('/');
    facts.push([
      'Teléfono',
      callable ? (
        <a key="phone" href={`tel:${user.phone.replace(/[^\d+]/g, '')}`} className="underline underline-offset-4">
          {user.phone}
        </a>
      ) : (
        user.phone
      ),
    ]);
  }
  facts.push(['Estado', userStateLabel(user)], ['Último ingreso', lastSignInWords(user.lastLoginAt)]);
  if (assigned) facts.push(['Permisos asignados', assigned]);
  facts.push(['Tiene cuenta desde', since(user.createdAt)]);

  return (
    <SetupPanelColumns label="Ficha de la persona">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-4 sm:gap-5">
          <Avatar name={user.displayName} email={user.email} photoUrl={user.photoUrl} size="xl" />
          <div className="min-w-0 flex-auto [overflow-wrap:anywhere] [&_h1]:text-panel-fg [&_p]:max-w-none [&_p]:text-panel-muted">
            <SetupPageHeader crumbs={[]} title={user.displayName} description={user.email} />
          </div>
          <div className="grid w-full grid-cols-2 gap-2 sm:flex sm:w-auto sm:flex-wrap sm:gap-3">
            <button type="button" className={setupPanelBtn} aria-label={`Editar datos de ${user.email}`} onClick={onEdit}>
              Editar datos
            </button>
            {onChangePhoto ? (
              <button type="button" className={setupPanelBtn} aria-label={`Cambiar foto de ${user.displayName}`} onClick={onChangePhoto}>
                Cambiar foto
              </button>
            ) : null}
            {user.isActive ? (
              <button type="button" className={setupPanelBtn} onClick={onChangeEmail}>
                Cambiar correo
              </button>
            ) : null}
            {onLoginAs ? (
              <button type="button" className={`${setupPanelBtnMain} col-span-2`} disabled={busy} onClick={onLoginAs}>
                Ver como {firstName(user)}
              </button>
            ) : null}
          </div>
        </div>
        {!user.isActive ? (
          <p className="mt-4 text-sm text-panel-muted">Está inactivo: reactivalo para poder cambiarle el correo.</p>
        ) : null}
        {pendingEmail ? (
          <p role="status" className="mt-4 rounded-lg bg-panel-line px-4 py-2 text-sm [overflow-wrap:anywhere]">
            <b>Cambio pendiente:</b> esperamos que confirme {pendingEmail}. Mientras tanto entra con {user.email}.
          </p>
        ) : null}
        <SetupPanelFacts facts={facts} />
      </div>
    </SetupPanelColumns>
  );
}
