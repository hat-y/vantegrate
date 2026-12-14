'use client';

import React, { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Mail, Pencil, UserPlus } from 'lucide-react';
import type { AssignableUser } from '@vantegrate/api-types';
import { useToast } from '@/core/components/ui/Toast';
import { useConfirm } from '@/core/components/ui/ConfirmDialog';
import { listAssignableUsers } from '../permissions/client';
import type { SetupApiError } from '../permissions/types';
import { sendPasswordLink } from '../users/client';
import { EMAIL_NOT_SENT_MESSAGE, NewUserModal } from './NewUserModal';
import { RenameUserModal } from './RenameUserModal';
import { SetupBreadcrumbs } from './SetupBreadcrumbs';

export const USERS_QUERY_KEY = ['setup', 'users'] as const;

const btnPrimary =
  'inline-flex items-center gap-2 rounded-lg bg-primary px-3 py-2 text-sm font-semibold text-white shadow-sm hover:opacity-90 disabled:cursor-not-allowed disabled:bg-surface-alt disabled:text-text-muted disabled:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 focus-visible:ring-offset-2';
const btnSecondary =
  'inline-flex items-center gap-1.5 rounded-lg border border-border-subtle px-3 py-1.5 text-xs font-semibold text-text-main hover:bg-surface-alt disabled:cursor-not-allowed disabled:text-text-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40';

/**
 * Setup → Administración → Usuarios (user-onboarding S1, S2). «Nuevo usuario» invites by email;
 * each row has «Enviar enlace»: the user gets a link to create or choose a password. The list DTO
 * does not say whether the person ever set a password, so one label covers both cases and the
 * toast tells which email went out (the backend picks invitation or recovery).
 */
export function UsersPage() {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const { showConfirm, dialog } = useConfirm();
  const [creating, setCreating] = useState(false);
  const [sendingId, setSendingId] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<AssignableUser | null>(null);

  const users = useQuery({ queryKey: USERS_QUERY_KEY, queryFn: listAssignableUsers, retry: false });
  const refresh = () => void queryClient.invalidateQueries({ queryKey: USERS_QUERY_KEY });

  const sendLink = async (user: AssignableUser) => {
    const ok = await showConfirm({
      title: 'Enviar enlace',
      description: `Se enviará un correo a ${user.email}.`,
      message: `Le enviaremos a ${user.email} un correo con un enlace para crear o elegir su contraseña. El enlace es de un solo uso y vence. Vos no vas a ver ninguna contraseña.`,
      confirmLabel: 'Enviar enlace',
    });
    if (!ok) return;
    setSendingId(user.id);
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
              ? 'El usuario está inactivo. Reactivalo antes de enviarle un enlace.'
              : e.message || 'No se pudo enviar el enlace.',
        type: 'error',
      });
    } finally {
      setSendingId(null);
    }
  };

  const forbidden = !!users.error && (users.error as SetupApiError).status === 403;

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <SetupBreadcrumbs
            crumbs={[
              { label: 'Configuración', href: '/setup' },
              { label: 'Administración', href: '/setup/administracion' },
              { label: 'Usuario' },
              { label: 'Usuarios' },
            ]}
          />
          <h1 className="font-display text-2xl font-bold text-text-main">Usuarios</h1>
          <p className="mt-1 max-w-2xl text-sm text-text-muted">
            Invitá a personas nuevas: reciben un correo con un enlace para crear su contraseña. Si
            alguien la olvidó, enviale un enlace para elegir una nueva.
          </p>
        </div>
        <button type="button" className={btnPrimary} onClick={() => setCreating(true)}>
          <UserPlus className="size-4" aria-hidden="true" />
          Nuevo usuario
        </button>
      </header>

      {users.isPending ? (
        <p className="text-sm text-text-muted">Cargando usuarios…</p>
      ) : forbidden ? (
        <p role="alert" className="rounded-xl border border-border-subtle bg-surface p-5 text-sm text-text-main">
          No tenés permiso para administrar usuarios.
        </p>
      ) : users.isError ? (
        <div role="alert" className="rounded-xl border border-status-danger/40 bg-status-danger/10 p-5 text-sm text-status-danger">
          <p>{(users.error as SetupApiError).message || 'No se pudieron cargar los usuarios.'}</p>
          <button type="button" className={`${btnSecondary} mt-3`} onClick={() => void users.refetch()}>
            Reintentar
          </button>
        </div>
      ) : users.data.length === 0 ? (
        <p className="text-sm text-text-muted">Todavía no hay usuarios.</p>
      ) : (
        <ul aria-label="Usuarios" className="divide-y divide-border-subtle rounded-xl border border-border-subtle bg-surface">
          {users.data.map((user) => (
            <li key={user.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
              <div className="min-w-0">
                <p className="truncate text-sm font-semibold text-text-main">
                  {user.displayName}
                  {!user.isActive ? (
                    <span className="ml-2 rounded-sm bg-surface-alt px-1.5 py-0.5 text-[11px] font-semibold text-text-muted">
                      Inactivo
                    </span>
                  ) : null}
                </p>
                <p className="truncate text-xs text-text-muted">{user.email}</p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  className={btnSecondary}
                  aria-label={`Editar nombre de ${user.email}`}
                  onClick={() => setRenaming(user)}
                >
                  <Pencil className="size-3.5" aria-hidden="true" />
                  Editar nombre
                </button>
                <button
                  type="button"
                  className={btnSecondary}
                  disabled={!user.isActive || sendingId === user.id}
                  aria-label={`Enviar enlace a ${user.email}`}
                  onClick={() => void sendLink(user)}
                >
                  <Mail className="size-3.5" aria-hidden="true" />
                  Enviar enlace
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}

      {creating ? (
        <NewUserModal
          open
          onClose={() => setCreating(false)}
          onInvited={(user) => {
            setCreating(false);
            refresh();
            toast({ title: `Le enviamos la invitación a ${user.email}`, type: 'success' });
          }}
          onSavedWithoutEmail={() => {
            setCreating(false);
            refresh();
            toast({ title: EMAIL_NOT_SENT_MESSAGE, type: 'error' });
          }}
        />
      ) : null}
      {renaming ? (
        <RenameUserModal
          user={renaming}
          onClose={() => setRenaming(null)}
          onRenamed={(user, displayName) => {
            setRenaming(null);
            refresh();
            toast({ title: `Guardamos el nombre de ${user.email}: ${displayName}`, type: 'success' });
          }}
        />
      ) : null}
      {dialog}
    </div>
  );
}
