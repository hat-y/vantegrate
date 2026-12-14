'use client';

import React, { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Mail } from 'lucide-react';
import type { AssignableUser } from '@vantegrate/api-types';
import StatusBadge from '@/core/components/ui/StatusBadge';
import { useToast } from '@/core/components/ui/Toast';
import { useConfirm } from '@/core/components/ui/ConfirmDialog';
import {
  grantPermissionSetGroupToUser,
  grantPermissionSetToUser,
  revokePermissionSetFromUser,
  revokePermissionSetGroupFromUser,
  setPermissionSetExpiration,
  setPermissionSetGroupExpiration,
} from '../../permissions/client';
import type { SetupApiError } from '../../permissions/types';
import {
  expirationFromDate,
  formatExpiration,
  NO_ACCESS,
  userStateLabel,
  USER_ACCESS_QUERY_KEY,
  type AccessEntry,
  type UserAccess,
} from '../../users/access';
import { sendPasswordLink } from '../../users/client';
import { SetupBreadcrumbs } from '../SetupBreadcrumbs';
import { SetupField, SetupSection, setupBtn, setupBtnPrimary, setupInput } from '../ui';

type Kind = 'set' | 'group';

const KIND = {
  set: {
    noun: 'conjunto',
    list: 'Conjuntos asignados',
    add: 'Agregar conjunto',
    removeTitle: 'Quitar conjunto',
    empty: 'Sin conjuntos asignados.',
    grant: grantPermissionSetToUser,
    revoke: revokePermissionSetFromUser,
    expire: setPermissionSetExpiration,
    dateId: 'user-set-exp',
    selectId: 'user-set-add',
  },
  group: {
    noun: 'grupo',
    list: 'Grupos asignados',
    add: 'Agregar grupo',
    removeTitle: 'Quitar grupo',
    empty: 'Sin grupos asignados.',
    grant: grantPermissionSetGroupToUser,
    revoke: revokePermissionSetGroupFromUser,
    expire: setPermissionSetGroupExpiration,
    dateId: 'user-group-exp',
    selectId: 'user-group-add',
  },
} as const;

/** One user, from what exists today: sets and groups they hold, and a password link. */
export function UserDetail({
  user,
  access,
  accessFailed,
  onRetryAccess,
  onBack,
}: {
  user: AssignableUser;
  access: UserAccess | undefined;
  accessFailed: boolean;
  onRetryAccess: () => void;
  onBack: () => void;
}) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const { showConfirm, dialog } = useConfirm();
  const [busy, setBusy] = useState<string | null>(null);

  const held = access?.byUser[user.id] ?? NO_ACCESS;

  /** Runs one change; the success toast does not depend on the refetch, the error toast offers «Reintentar». */
  const run = async (id: string, work: () => Promise<void>, success: string) => {
    setBusy(id);
    try {
      await work();
      toast({ title: success, type: 'success' });
      void queryClient.invalidateQueries({ queryKey: USER_ACCESS_QUERY_KEY });
      return true;
    } catch (err) {
      const e = err as SetupApiError;
      toast({
        title: e.message || 'No se pudo guardar el cambio.',
        type: 'error',
        action: { label: 'Reintentar', onClick: () => void run(id, work, success) },
      });
      return false;
    } finally {
      setBusy(null);
    }
  };

  const sendLink = async () => {
    const ok = await showConfirm({
      title: 'Enviar enlace',
      description: `Se enviará un correo a ${user.email}.`,
      message: `Le enviaremos a ${user.email} un correo con un enlace para crear o elegir su contraseña. El enlace es de un solo uso y vence. Vos no vas a ver ninguna contraseña.`,
      confirmLabel: 'Enviar enlace',
    });
    if (!ok) return;
    const attempt = async () => {
      setBusy('link');
      try {
        const sent = await sendPasswordLink(user.id);
        toast({
          title:
            sent.purpose === 'invite'
              ? `Le enviamos la invitación a ${user.email}`
              : `Le enviamos el enlace de recuperación a ${user.email}`,
          type: 'success',
        });
      } catch (err) {
        const e = err as SetupApiError;
        toast({
          title:
            e.code === 'EMAIL_NOT_SENT'
              ? 'No pudimos enviar el correo. Probá de nuevo en unos minutos.'
              : e.code === 'USER_INACTIVE'
                ? 'El usuario está inactivo. No se le puede enviar un enlace.'
                : e.message || 'No se pudo enviar el enlace.',
          type: 'error',
          action: { label: 'Reintentar', onClick: () => void attempt() },
        });
      } finally {
        setBusy(null);
      }
    };
    await attempt();
  };

  const revoke = async (kind: Kind, entry: AccessEntry) => {
    const k = KIND[kind];
    const ok = await showConfirm({
      title: k.removeTitle,
      description: `${user.displayName} deja de tener «${entry.label}».`,
      message: `¿Querés quitarle ${kind === 'set' ? 'el conjunto' : 'el grupo'} «${entry.label}» a ${user.displayName}? Pierde lo que ese ${k.noun} le permitía hacer.`,
      confirmLabel: 'Quitar',
      destructive: true,
    });
    if (!ok) return;
    await run(
      `${kind}-${entry.key}`,
      () => k.revoke(user.id, entry.key),
      `Quitamos «${entry.label}» a ${user.displayName}.`,
    );
  };

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <SetupBreadcrumbs
            crumbs={[
              { label: 'Configuración', href: '/setup' },
              { label: 'Administración', href: '/setup/administracion' },
              { label: 'Usuarios' },
              { label: user.displayName },
            ]}
          />
          <h1 className="font-display text-2xl font-bold text-text-main">{user.displayName}</h1>
          <p className="mt-1 text-sm text-text-muted">{user.email}</p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <StatusBadge status={user.isActive ? 'success' : 'neutral'}>
            {userStateLabel(user)}
          </StatusBadge>
          <button type="button" className={setupBtn} onClick={onBack}>
            <ArrowLeft className="size-4" aria-hidden="true" />
            Volver a usuarios
          </button>
        </div>
      </header>

      <SetupSection
        id="user-access"
        title="Conjuntos y grupos"
        hint="Lo que puede hacer sale de la suma de sus conjuntos y de los grupos a los que pertenece."
      >
        {accessFailed ? (
          <div role="alert" className="space-y-2 text-sm text-status-danger">
            <p>No pudimos cargar lo que tiene asignado.</p>
            <button type="button" className={setupBtn} onClick={onRetryAccess}>
              Reintentar
            </button>
          </div>
        ) : !access ? (
          <p className="text-sm text-text-muted">Cargando conjuntos y grupos…</p>
        ) : (
          <div className="space-y-8">
            {(['set', 'group'] as const).map((kind) => (
              <AssignmentBlock
                key={kind}
                kind={kind}
                user={user}
                entries={kind === 'set' ? held.sets : held.groups}
                options={kind === 'set' ? access.sets : access.groups}
                busy={busy}
                run={run}
                onRevoke={(entry) => void revoke(kind, entry)}
              />
            ))}
          </div>
        )}
      </SetupSection>

      <SetupSection
        id="user-password"
        title="Acceso"
        hint="Nadie ve ni escribe contraseñas: la persona elige la suya desde un enlace."
      >
        {user.isActive ? (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="max-w-[65ch] text-sm text-text-main">
              Le mandamos un enlace a su correo para que cambie la contraseña.
            </p>
            <button
              type="button"
              className={setupBtn}
              disabled={busy === 'link'}
              onClick={() => void sendLink()}
            >
              <Mail className="size-4" aria-hidden="true" />
              Enviar enlace para cambiar contraseña
            </button>
          </div>
        ) : (
          <p className="max-w-[65ch] text-sm text-text-muted">
            Está inactivo: no se le puede enviar un enlace hasta que vuelva a estar activo.
          </p>
        )}
      </SetupSection>
      {dialog}
    </div>
  );
}

function AssignmentBlock({
  kind,
  user,
  entries,
  options,
  busy,
  run,
  onRevoke,
}: {
  kind: Kind;
  user: AssignableUser;
  entries: AccessEntry[];
  options: { key: string; label: string }[];
  busy: string | null;
  run: (id: string, work: () => Promise<void>, success: string) => Promise<boolean>;
  onRevoke: (entry: AccessEntry) => void;
}) {
  const k = KIND[kind];
  const [pick, setPick] = useState('');
  const [date, setDate] = useState('');
  const [editing, setEditing] = useState<string | null>(null);
  const [editDate, setEditDate] = useState('');

  const free = options.filter((o) => !entries.some((e) => e.key === o.key));
  const chosen = pick || free[0]?.key || '';

  const add = async () => {
    const option = options.find((o) => o.key === chosen);
    if (!option) return;
    const ok = await run(
      `${kind}-add`,
      () => k.grant(user.id, option.key, date ? expirationFromDate(date) : undefined),
      `Agregamos «${option.label}» a ${user.displayName}.`,
    );
    if (ok) {
      setPick('');
      setDate('');
    }
  };

  const saveExpiration = async (entry: AccessEntry, value: string | null) => {
    const ok = await run(
      `${kind}-${entry.key}`,
      () => k.expire(user.id, entry.key, value ? expirationFromDate(value) : null),
      `Actualizamos el vencimiento de «${entry.label}».`,
    );
    if (ok) setEditing(null);
  };

  return (
    <div className="space-y-3">
      <h3 className="text-base font-semibold text-text-main">
        {kind === 'set' ? 'Conjuntos' : 'Grupos'}
      </h3>
      {entries.length === 0 ? (
        <p className="text-sm text-text-muted">{k.empty}</p>
      ) : (
        <ul
          aria-label={k.list}
          className="divide-y divide-border-subtle rounded-lg border border-border-subtle"
        >
          {entries.map((entry) => (
            <li key={entry.key} className="space-y-3 px-4 py-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-text-main">{entry.label}</p>
                  <p className="text-sm text-text-muted">
                    {entry.expirationDate
                      ? `vence el ${formatExpiration(entry.expirationDate)}`
                      : 'sin vencimiento'}
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    className={setupBtn}
                    aria-label={`Cambiar vencimiento de ${entry.label}`}
                    onClick={() => {
                      setEditing(editing === entry.key ? null : entry.key);
                      setEditDate(entry.expirationDate?.slice(0, 10) ?? '');
                    }}
                  >
                    Cambiar vencimiento
                  </button>
                  <button
                    type="button"
                    className={setupBtn}
                    aria-label={`Quitar ${entry.label}`}
                    disabled={busy === `${kind}-${entry.key}`}
                    onClick={() => onRevoke(entry)}
                  >
                    Quitar
                  </button>
                </div>
              </div>
              {editing === entry.key ? (
                <div className="flex flex-wrap items-end gap-3">
                  <SetupField id={`exp-${kind}-${entry.key}`} label={`Nuevo vencimiento de ${entry.label}`}>
                    {(aria) => (
                      <input
                        {...aria}
                        type="date"
                        value={editDate}
                        onChange={(e) => setEditDate(e.target.value)}
                        className={setupInput}
                      />
                    )}
                  </SetupField>
                  <button
                    type="button"
                    className={setupBtnPrimary}
                    disabled={!editDate}
                    onClick={() => void saveExpiration(entry, editDate)}
                  >
                    Guardar vencimiento
                  </button>
                  {entry.expirationDate ? (
                    <button
                      type="button"
                      className={setupBtn}
                      onClick={() => void saveExpiration(entry, null)}
                    >
                      Quitar vencimiento
                    </button>
                  ) : null}
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      )}

      {free.length > 0 ? (
        <div className="flex flex-wrap items-end gap-3">
          <SetupField id={k.selectId} label={k.add}>
            {(aria) => (
              <select
                {...aria}
                value={chosen}
                onChange={(e) => setPick(e.target.value)}
                className={setupInput}
              >
                {free.map((o) => (
                  <option key={o.key} value={o.key}>
                    {o.label}
                  </option>
                ))}
              </select>
            )}
          </SetupField>
          <SetupField id={k.dateId} label="Vence el (opcional)">
            {(aria) => (
              <input
                {...aria}
                type="date"
                value={date}
                onChange={(e) => setDate(e.target.value)}
                className={setupInput}
              />
            )}
          </SetupField>
          <button
            type="button"
            className={setupBtnPrimary}
            disabled={busy === `${kind}-add`}
            onClick={() => void add()}
          >
            {k.add}
          </button>
        </div>
      ) : null}
    </div>
  );
}
