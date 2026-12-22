'use client';

import React from 'react';
import { KeyRound, Lock } from 'lucide-react';
import type { AssignableUser } from '@vantegrate/api-types';
import { SetupRow, SetupRows, SetupSection, setupBtn } from '../ui';
import { firstName } from './ProfilePanel';

/** A row of «Cómo entra» that does something: the whole row is its button. */
function ActionRow({
  icon,
  title,
  detail,
  disabled,
  onSelect,
}: {
  icon: React.ReactNode;
  title: string;
  detail: string;
  disabled?: boolean;
  onSelect: () => void;
}) {
  return (
    <div className="relative border-t border-border-subtle first-of-type:border-t-0">
      <SetupRows>
        <SetupRow
          lead={<span className="grid size-8 place-items-center rounded-lg bg-primary-soft text-primary">{icon}</span>}
          title={title}
          detail={detail}
        />
      </SetupRows>
      <button
        type="button"
        aria-label={title}
        disabled={disabled}
        onClick={onSelect}
        className="absolute inset-0 rounded-lg hover:bg-primary/5 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary disabled:cursor-not-allowed disabled:bg-surface/60"
      />
    </div>
  );
}

/** «Cómo entra»: the password link and the open sessions of the person. */
export function SignInBox({
  user,
  invitation,
  linkBusy,
  busy,
  onSendLink,
  onRevokeSessions,
}: {
  user: AssignableUser;
  /** Where the invitation stands; `undefined` while unknown (the generic link shows). */
  invitation?: 'pending' | 'sent' | 'accepted';
  linkBusy: boolean;
  busy: boolean;
  onSendLink: () => void;
  onRevokeSessions: () => void;
}) {
  const inviting = invitation === 'pending' || invitation === 'sent';
  return (
    <SetupSection id="como-entra" title="Cómo entra">
      {invitation === 'pending' ? (
        <p role="status" className="rounded-lg border border-border-subtle bg-surface-alt px-3 py-2 text-sm text-text-main">
          <b>Invitación pendiente de envío</b>
          <br />
          Todavía no le mandamos el correo: no puede entrar hasta que reciba la invitación.
        </p>
      ) : null}
      <div>
        {user.isActive ? (
          <ActionRow
            icon={<KeyRound aria-hidden="true" className="size-4" />}
            title={
              invitation === 'pending'
                ? 'Enviar invitación'
                : invitation === 'sent'
                  ? 'Reenviar invitación'
                  : 'Enviar enlace para cambiar contraseña'
            }
            detail={inviting ? 'Le llega por correo y vence en 48 horas' : 'Le llega por correo y se usa una sola vez'}
            disabled={linkBusy}
            onSelect={onSendLink}
          />
        ) : (
          <p className="pb-2 text-sm text-text-muted">
            Está inactivo: no se le puede enviar un enlace hasta que vuelva a estar activo.
          </p>
        )}
        <ActionRow
          icon={<Lock aria-hidden="true" className="size-4" />}
          title="Cerrar sus sesiones"
          detail="Tiene que volver a entrar"
          disabled={busy}
          onSelect={onRevokeSessions}
        />
      </div>
    </SetupSection>
  );
}

/** Deactivate or reactivate the person. */
export function StateBox({
  user,
  isSelf,
  busy,
  onDeactivate,
  onReactivate,
}: {
  user: AssignableUser;
  /** The signed-in administrator is this person: they cannot deactivate themselves. */
  isSelf: boolean;
  busy: boolean;
  onDeactivate: () => void;
  onReactivate: () => void;
}) {
  const name = firstName(user);
  return (
    <SetupSection id="estado" title={user.isActive ? `Desactivar a ${name}` : `Reactivar a ${name}`}>
      <p className="max-w-[56ch] text-sm text-text-muted">
        {!user.isActive
          ? 'Está inactivo. Al reactivarlo vuelve a entrar con la misma contraseña.'
          : isSelf
            ? 'No podés desactivar tu propia cuenta.'
            : 'Deja de entrar al instante. No se borra nada y lo podés reactivar cuando quieras.'}
      </p>
      {user.isActive && isSelf ? null : (
        <div className="flex justify-end">
          <button
            type="button"
            className={`${setupBtn} ${user.isActive ? '!text-status-danger' : ''}`}
            disabled={busy}
            onClick={user.isActive ? onDeactivate : onReactivate}
          >
            {user.isActive ? 'Desactivar' : 'Reactivar'}
          </button>
        </div>
      )}
    </SetupSection>
  );
}
