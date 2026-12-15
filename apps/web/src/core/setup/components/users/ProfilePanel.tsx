'use client';

import React from 'react';
import { Mail, Pencil } from 'lucide-react';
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

/** A thing that needs a backend that does not exist yet: shown, not clickable. */
function SoonRow({ label }: { label: string }) {
  return (
    <div
      aria-disabled="true"
      className="flex cursor-not-allowed items-center justify-between gap-3 border-t border-border-subtle py-2 text-sm text-text-muted first:border-t-0"
    >
      <span>{label}</span>
      <span className="whitespace-nowrap rounded-full border border-dashed border-border-strong px-2 py-0.5 text-xs font-medium">
        Próximamente
      </span>
    </div>
  );
}

const CARD = 'rounded-xl border border-border-subtle bg-surface p-5';
const H2 = 'font-display text-lg font-semibold text-text-main';
const HINT = 'mt-1 text-xs text-text-muted';

/** Right column of the user detail: who the person is, how they get in and their state. */
export function ProfilePanel({
  user,
  onRename,
  linkBusy,
  onSendLink,
}: {
  user: AssignableUser;
  onRename: () => void;
  linkBusy: boolean;
  onSendLink: () => void;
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
        <SoonRow label="Cambiar email" />
        <p className={HINT}>Al cambiar el email avisaremos a los dos correos.</p>
      </section>

      <section aria-labelledby="h-acceso" className={CARD}>
        <h2 id="h-acceso" className={H2}>
          Acceso
        </h2>
        <p className={`${HINT} mb-3`}>La persona elige su contraseña desde un enlace que le llega por correo.</p>
        {user.isActive ? (
          <button
            type="button"
            className={`${setupBtnPrimary} w-full justify-start whitespace-normal text-left`}
            disabled={linkBusy}
            onClick={onSendLink}
          >
            <Mail className="size-4 shrink-0" aria-hidden="true" />
            Enviar enlace para cambiar contraseña
          </button>
        ) : (
          <p className="text-sm text-text-muted">
            Está inactivo: no se le puede enviar un enlace hasta que vuelva a estar activo.
          </p>
        )}
        <div className="mt-2">
          <SoonRow label="Cerrar sesiones" />
        </div>
      </section>

      <section aria-labelledby="h-estado" className={CARD}>
        <h2 id="h-estado" className={H2}>
          Estado
        </h2>
        <p className={`${HINT} mb-2`}>Si está inactiva, no puede entrar.</p>
        <SoonRow label="Desactivar" />
      </section>
    </aside>
  );
}
