'use client';

import React from 'react';
import { AtSign, Eye, LogOut, Mail, Pencil, UserCheck, UserX } from 'lucide-react';
import type { AssignableUser } from '@vantegrate/api-types';
import StatusBadge from '@/core/components/ui/StatusBadge';
import { userStateLabel } from '../../users/access';
import { setupBtn, setupBtnPrimary } from '../ui';

/** Up to two initials of the name; the email's first letter when there is no name. */
export function initialsOf(user: Pick<AssignableUser, 'displayName' | 'email'>): string {
  const words = user.displayName.trim().split(/\s+/).filter(Boolean);
  const letters = words.length > 1 ? [words[0]![0], words[1]![0]] : [(words[0] ?? user.email)[0]];
  return letters.join('').toUpperCase();
}

const CARD = 'rounded-xl border border-border-subtle bg-surface p-5';
const H2 = 'font-display text-base font-semibold text-primary';
const HINT = 'mt-1 text-xs text-text-muted';

/** Right column of the user detail: who the person is, how they get in and their state. */
export function ProfilePanel({
  user,
  isSelf,
  pendingEmail,
  busy,
  onRename,
  onChangeEmail,
  invitation,
  linkBusy,
  onSendLink,
  onRevokeSessions,
  onDeactivate,
  onReactivate,
  onLoginAs,
}: {
  user: AssignableUser;
  /** The signed-in administrator is this person: they cannot deactivate themselves. */
  isSelf: boolean;
  /** An email change was requested in this visit and is waiting for the new address to confirm it. */
  pendingEmail: string | null;
  /** An action is running: the buttons wait. */
  busy: boolean;
  onRename: () => void;
  onChangeEmail: () => void;
  /** Where the invitation stands; `undefined` while unknown (the generic link button shows). */
  invitation?: 'pending' | 'sent' | 'accepted';
  linkBusy: boolean;
  onSendLink: () => void;
  onRevokeSessions: () => void;
  onDeactivate: () => void;
  onReactivate: () => void;
  /** Present only when «Ver como» may be offered for this person. */
  onLoginAs?: () => void;
}) {
  return (
    <aside aria-label="Ficha de la persona" className="space-y-5 min-[1180px]:sticky min-[1180px]:top-0 min-[1180px]:self-start">
      <section aria-labelledby="h-ficha" className={CARD}>
        <div className="mb-3 flex items-center gap-3.5">
          <span
            aria-hidden="true"
            className="grid size-14 shrink-0 place-items-center rounded-full border border-primary-soft bg-primary-soft font-display text-xl font-bold text-primary"
          >
            {initialsOf(user)}
          </span>
          <div className="min-w-0">
            <h2 id="h-ficha" className={`${H2} break-words`}>
              {user.displayName}
            </h2>
            <p className="mb-1.5 break-words text-sm text-text-muted">{user.email}</p>
            <StatusBadge status={user.isActive ? 'success' : 'neutral'}>{userStateLabel(user)}</StatusBadge>
          </div>
        </div>
        <button
          type="button"
          className={`${setupBtn} mb-2 w-full justify-start`}
          aria-label={`Editar nombre de ${user.email}`}
          onClick={onRename}
        >
          <Pencil className="size-4 shrink-0" aria-hidden="true" />
          Editar nombre
        </button>
        {user.isActive ? (
          <>
            <button type="button" className={`${setupBtn} w-full justify-start`} onClick={onChangeEmail}>
              <AtSign className="size-4 shrink-0" aria-hidden="true" />
              Cambiar email
            </button>
            <p className={HINT}>Al cambiar el email avisaremos a los dos correos.</p>
          </>
        ) : (
          <p className={HINT}>Está inactivo: reactivalo para poder cambiarle el email.</p>
        )}
        {pendingEmail ? (
          <p
            role="status"
            className="mt-2 rounded-lg border border-border-subtle bg-surface-alt px-3 py-2 text-xs text-text-main"
          >
            <b>Cambio pendiente:</b> esperamos que confirme {pendingEmail}. Mientras tanto entra con {user.email}.
          </p>
        ) : null}
      </section>

      <section aria-labelledby="h-acceso" className={CARD}>
        <h2 id="h-acceso" className={H2}>
          Acceso
        </h2>
        <p className={`${HINT} mb-3`}>La persona elige su contraseña desde un enlace que le llega por correo.</p>
        {invitation === 'pending' ? (
          <p
            role="status"
            className="mb-3 rounded-lg border border-border-subtle bg-surface-alt px-3 py-2 text-xs text-text-main"
          >
            <b>Invitación pendiente de envío</b>
            <br />
            Todavía no le mandamos el correo: no puede entrar hasta que reciba la invitación.
          </p>
        ) : null}
        {user.isActive ? (
          <button
            type="button"
            className={`${setupBtnPrimary} w-full justify-start whitespace-normal text-left`}
            disabled={linkBusy}
            onClick={onSendLink}
          >
            <Mail className="size-4 shrink-0" aria-hidden="true" />
            {invitation === 'pending'
              ? 'Enviar invitación'
              : invitation === 'sent'
                ? 'Reenviar invitación'
                : 'Enviar enlace para cambiar contraseña'}
          </button>
        ) : (
          <p className="text-sm text-text-muted">
            Está inactivo: no se le puede enviar un enlace hasta que vuelva a estar activo.
          </p>
        )}
        <button
          type="button"
          className={`${setupBtn} mt-2 w-full justify-start`}
          disabled={busy}
          onClick={onRevokeSessions}
        >
          <LogOut className="size-4 shrink-0" aria-hidden="true" />
          Cerrar sesiones
        </button>
        {onLoginAs ? (
          <>
            <button
              type="button"
              className={`${setupBtn} mt-2 w-full justify-start`}
              disabled={busy}
              onClick={onLoginAs}
            >
              <Eye className="size-4 shrink-0" aria-hidden="true" />
              Ver como
            </button>
            <p className={HINT}>Entrás como esta persona para comprobar qué ve y qué puede hacer.</p>
          </>
        ) : null}
      </section>

      <section aria-labelledby="h-estado" className={CARD}>
        <h2 id="h-estado" className={H2}>
          Estado
        </h2>
        <p className={`${HINT} mb-2`}>Si está inactiva, no puede entrar.</p>
        {!user.isActive ? (
          <button
            type="button"
            className={`${setupBtn} w-full justify-start`}
            disabled={busy}
            onClick={onReactivate}
          >
            <UserCheck className="size-4 shrink-0" aria-hidden="true" />
            Reactivar
          </button>
        ) : isSelf ? (
          <p className="text-sm text-text-muted">No podés desactivar tu propia cuenta.</p>
        ) : (
          <button
            type="button"
            className={`${setupBtn} w-full justify-start text-status-danger`}
            disabled={busy}
            onClick={onDeactivate}
          >
            <UserX className="size-4 shrink-0" aria-hidden="true" />
            Desactivar
          </button>
        )}
      </section>
    </aside>
  );
}
