'use client';

import { userMessage } from '@/core/lib/errors/userError';
import React, { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { ArrowLeft, ExternalLink, Minus, Plus } from 'lucide-react';
import type { AssignableUser } from '@vantegrate/api-types';
import { useToast } from '@/core/components/ui/Toast';
import { useConfirm } from '@/core/components/ui/ConfirmDialog';
import { actionsFailed, useVantiosActions } from '@/core/modules/vantios/setup/VantiosActionGrantsPane';
import {
  fetchObjectCatalog,
  fetchTabCatalog,
  grantPermissionSetGroupToUser,
  grantPermissionSetToUser,
  revokePermissionSetFromUser,
  revokePermissionSetGroupFromUser,
} from '../../permissions/client';
import { FALLBACK_OBJECT_CATALOG, type SetupObjectCatalog } from '../../permissions/objectCatalog';
import type { TabCatalogEntry } from '../../permissions/tabCatalog';
import type { SetupApiError } from '../../permissions/types';
import { NO_ACCESS, USER_ACCESS_QUERY_KEY, type AccessEntry, type UserAccess } from '../../users/access';
import { personAbilities, plainLine } from '../../users/abilities';
import {
  deactivateUser,
  fetchCanLoginAs,
  fetchInvitationStatus,
  fetchMyEmail,
  reactivateUser,
  revokeUserSessions,
  sendPasswordLink,
  startLoginAs,
} from '../../users/client';
import { useLogout } from '@/core/auth/useLogout';
import type { CatalogContext } from '../permission-set-groups/grantPhrase';
import { SetupPageHeader, SetupRowMenu, SetupSection, setupBtn, setupBtnPrimary } from '../ui';
import { AbilitiesSection } from '../abilities/AbilitiesSection';
import { AssignModal, type AssignKind, type AssignOption } from './AssignModal';
import { RenameUserModal } from '../RenameUserModal';
import { ChangeEmailModal } from './ChangeEmailModal';
import { ProfilePanel } from './ProfilePanel';

const EMPTY_TABS: TabCatalogEntry[] = [];
const SETS_HREF = '/setup/administracion/permission-sets';
const GROUPS_HREF = '/setup/administracion/permission-set-groups';

const KIND = {
  set: {
    noun: 'conjunto',
    removeTitle: 'Quitar conjunto',
    label: 'Conjunto',
    href: SETS_HREF,
    grant: grantPermissionSetToUser,
    revoke: revokePermissionSetFromUser,
  },
  group: {
    noun: 'grupo',
    removeTitle: 'Quitar grupo',
    label: 'Grupo',
    href: GROUPS_HREF,
    grant: grantPermissionSetGroupToUser,
    revoke: revokePermissionSetGroupFromUser,
  },
} as const;

/** Plain Spanish for the refusals that trying again cannot fix; empty `text` means «use the generic one». */
function stateFailure(err: unknown): { text: string; retry: boolean } {
  switch ((err as SetupApiError).code) {
    case 'CANNOT_DEACTIVATE_SELF':
      return { text: 'No podés desactivar tu propia cuenta.', retry: false };
    case 'LAST_SETUP_MANAGER':
      return {
        text: 'No se puede desactivar: es la única persona que administra la configuración. Dale ese permiso a otra persona primero.',
        retry: false,
      };
    case 'USER_NOT_FOUND':
      return { text: 'Esa persona ya no existe.', retry: false };
    default:
      return { text: '', retry: true };
  }
}

/** One user in two columns: what they hold (left) and who they are and how they get in (right). */
export function UserDetail({
  user,
  access,
  accessFailed,
  onRetryAccess,
  onBack,
  onChanged,
}: {
  user: AssignableUser;
  access: UserAccess | undefined;
  accessFailed: boolean;
  onRetryAccess: () => void;
  onBack: () => void;
  /** The person changed (name, state): the caller refreshes the users list. */
  onChanged: () => void;
}) {
  const queryClient = useQueryClient();
  const router = useRouter();
  const { toast } = useToast();
  const { showConfirm, dialog } = useConfirm();
  const [busy, setBusy] = useState<string | null>(null);
  const [assigning, setAssigning] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [changingEmail, setChangingEmail] = useState(false);
  const [pendingEmail, setPendingEmail] = useState<string | null>(null);
  const logout = useLogout();
  const me = useQuery({ queryKey: ['setup', 'users', 'my-email'], queryFn: fetchMyEmail, retry: false });
  const canLoginAsGrant = useQuery({ queryKey: ['setup', 'users', 'can-login-as'], queryFn: fetchCanLoginAs, retry: false });
  const isSelf = !!me.data && me.data === user.email.trim().toLowerCase();

  // Convenience only (the backend refuses administrators, inactive people and yourself too).
  const canLoginAs =
    canLoginAsGrant.data === true &&
    user.isActive &&
    !isSelf &&
    user.roleKey?.trim().toLowerCase() !== 'admin';

  const held = access?.byUser[user.id] ?? NO_ACCESS;
  const invitationKey = ['setup', 'users', 'invitation', user.id] as const;
  // A failed lookup only hides the invitation state: the generic link button stays.
  const invitation = useQuery({
    queryKey: invitationKey,
    queryFn: () => fetchInvitationStatus(user.id),
    retry: false,
  }).data?.state;

  const objectCatalog = useQuery({ queryKey: ['setup', 'object-catalog'], queryFn: fetchObjectCatalog, retry: false });
  const tabCatalog = useQuery({ queryKey: ['setup', 'tab-catalog'], queryFn: fetchTabCatalog, retry: false });
  const vantios = useVantiosActions();
  const catalog = useMemo<SetupObjectCatalog>(
    () => objectCatalog.data ?? { objects: [...FALLBACK_OBJECT_CATALOG], fields: [] },
    [objectCatalog.data],
  );
  const tabs = tabCatalog.data?.tabs ?? EMPTY_TABS;
  const vantiosActions = vantios.isSuccess ? vantios.data : undefined;
  const ctx = useMemo<CatalogContext>(
    () => ({ catalog, tabs, actions: vantiosActions ?? [] }),
    [catalog, tabs, vantiosActions],
  );
  const catalogsSettled = !objectCatalog.isPending && !tabCatalog.isPending && !vantios.isPending;

  /** Runs one change; the success toast does not depend on the refetch, the error toast offers «Reintentar». */
  const run = async (id: string, work: () => Promise<void>, success: string) => {
    setBusy(id);
    try {
      await work();
      toast({ title: success, type: 'success' });
      void queryClient.invalidateQueries({ queryKey: USER_ACCESS_QUERY_KEY });
      return true;
    } catch (err) {
      toast({
        title: userMessage(err, 'No se pudo guardar el cambio. Intentá de nuevo.'),
        type: 'error',
        action: { label: 'Reintentar', onClick: () => void run(id, work, success) },
      });
      return false;
    } finally {
      setBusy(null);
    }
  };

  const sendLink = async () => {
    const inviting = invitation === 'pending' || invitation === 'sent';
    const ok = await showConfirm({
      title: inviting ? 'Enviar invitación' : 'Enviar enlace',
      description: `Se enviará un correo a ${user.email}.`,
      message: inviting
        ? `Le enviaremos a ${user.email} un correo con el enlace para crear su contraseña. El enlace es de un solo uso y vence en 48 horas. Vos no vas a ver ninguna contraseña.`
        : `Le enviaremos a ${user.email} un correo con un enlace para crear o elegir su contraseña. El enlace es de un solo uso y vence. Vos no vas a ver ninguna contraseña.`,
      confirmLabel: inviting ? 'Enviar invitación' : 'Enviar enlace',
    });
    if (!ok) return;
    const attempt = async () => {
      setBusy('link');
      try {
        const sent = await sendPasswordLink(user.id);
        void queryClient.invalidateQueries({ queryKey: invitationKey });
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
                : userMessage(err, 'No se pudo enviar el enlace. Probá de nuevo.'),
          type: 'error',
          action: { label: 'Reintentar', onClick: () => void attempt() },
        });
      } finally {
        setBusy(null);
      }
    };
    await attempt();
  };

  /** One admin action on this person: success toast, or a plain error toast (with «Reintentar» when trying again can help). */
  const perform = async (
    id: string,
    work: () => Promise<unknown>,
    success: string,
    failure: (err: unknown) => { text: string; retry: boolean },
    after?: () => void,
  ): Promise<void> => {
    setBusy(id);
    try {
      await work();
      toast({ title: success, type: 'success' });
      onChanged();
      after?.();
    } catch (err) {
      const { text, retry } = failure(err);
      toast({
        title: text,
        type: 'error',
        ...(retry ? { action: { label: 'Reintentar', onClick: () => void perform(id, work, success, failure, after) } } : {}),
      });
    } finally {
      setBusy(null);
    }
  };

  const revokeSessions = async () => {
    const ok = await showConfirm({
      title: 'Cerrar sesiones',
      description: `Cierra la sesión de ${user.displayName} en todos sus dispositivos.`,
      message: isSelf
        ? 'Esto cierra tus sesiones en todos tus dispositivos ahora mismo. También vas a salir vos de esta pantalla y vas a tener que volver a iniciar sesión.'
        : `Esto cierra la sesión de ${user.displayName} en todos sus dispositivos ahora mismo. Va a tener que volver a iniciar sesión.`,
      confirmLabel: 'Cerrar sesiones',
      destructive: true,
    });
    if (!ok) return;
    await perform(
      'sessions',
      () => revokeUserSessions(user.id),
      isSelf ? 'Cerramos tus sesiones.' : `Cerramos las sesiones de ${user.displayName}.`,
      (err) => {
        const known = stateFailure(err);
        return known.text ? known : { text: 'No pudimos cerrar las sesiones. Probá de nuevo.', retry: true };
      },
      isSelf ? () => void logout() : undefined,
    );
  };

  const setActive = async (active: boolean) => {
    const name = user.displayName;
    const ok = await showConfirm({
      title: active ? `Reactivar a ${name}` : `Desactivar a ${name}`,
      description: active
        ? `${name} vuelve a poder entrar a la plataforma.`
        : `${name} deja de poder entrar y se le cierran las sesiones.`,
      message: active
        ? `${name} vuelve a poder entrar con la misma contraseña que tenía.`
        : `${name} no va a poder entrar y sus sesiones se cierran ahora mismo. Sus datos se conservan y podés reactivar el acceso cuando quieras.`,
      confirmLabel: active ? 'Reactivar' : 'Desactivar',
      destructive: !active,
    });
    if (!ok) return;
    await perform(
      'state',
      () => (active ? reactivateUser(user.id) : deactivateUser(user.id)),
      active ? `Reactivamos a ${name}.` : `Desactivamos a ${name}.`,
      (err) => {
        const known = stateFailure(err);
        return known.text
          ? known
          : { text: `No pudimos ${active ? 'reactivar' : 'desactivar'} a ${name}. Probá de nuevo.`, retry: true };
      },
    );
  };

  const loginAs = async () => {
    const name = user.displayName;
    const ok = await showConfirm({
      title: `Ver como ${name}`,
      description: `Vas a entrar como ${name}. Las acciones son reales y quedan registradas.`,
      message: `Vas a ver la plataforma tal como la ve ${name}, con sus permisos. Lo que hagas queda registrado como hecho por vos en nombre de ${name}. Para volver a tu sesión usá «Salir» en la barra de arriba.`,
      confirmLabel: 'Ver como',
    });
    if (!ok) return;
    setBusy('login-as');
    try {
      await startLoginAs(user.id);
      // A hard navigation: the server layout must read the new session (and its banner).
      window.location.href = '/inicio';
    } catch (err) {
      toast({ title: userMessage(err, `No pudimos entrar como ${name}. Probá de nuevo.`), type: 'error' });
      setBusy(null);
    }
  };

  const revoke = async (kind: AssignKind, held: AccessEntry) => {
    const k = KIND[kind];
    const ok = await showConfirm({
      title: k.removeTitle,
      description: `${user.displayName} deja de tener «${held.label}».`,
      message: `¿Querés quitarle ${kind === 'set' ? 'el conjunto' : 'el grupo'} «${held.label}» a ${user.displayName}? Pierde lo que ese ${k.noun} le permitía hacer.`,
      confirmLabel: 'Quitar',
      destructive: true,
    });
    if (!ok) return;
    await run(
      `${kind}-${held.key}`,
      () => k.revoke(user.id, held.key),
      `Quitamos «${held.label}» a ${user.displayName}.`,
    );
  };

  const assign = async (kind: AssignKind, option: AssignOption) => {
    const ok = await run(
      `${kind}-add`,
      () => KIND[kind].grant(user.id, option.key),
      `Agregamos «${option.label}» a ${user.displayName}.`,
    );
    if (ok) setAssigning(false);
  };

  const rows = access
    ? [
        ...held.groups.map((item) => ({ kind: 'group' as const, item })),
        ...held.sets.map((item) => ({ kind: 'set' as const, item })),
      ]
    : [];
  const optionsFor = (kind: AssignKind, taken: AccessEntry[]): AssignOption[] =>
    (access ? (kind === 'set' ? access.sets : access.groups) : [])
      .filter((o) => !taken.some((t) => t.key === o.key))
      .map((o) => ({ ...o, line: plainLine(kind, o.key, access!, ctx) }));
  const abilities = access && catalogsSettled ? personAbilities(held.sets, held.groups, access, ctx) : null;

  return (
    <div className="space-y-6">
      <SetupPageHeader
        crumbs={[
          { label: 'Configuración', href: '/setup' },
          { label: 'Personas y acceso' },
          { label: 'Usuarios', href: '/setup/administracion/users' },
          { label: user.displayName },
        ]}
        title={user.displayName}
        description="Qué tiene asignado y cómo entra a la plataforma."
        actions={
          <button type="button" className={setupBtn} onClick={onBack}>
            <ArrowLeft className="size-4" aria-hidden="true" />
            Volver a usuarios
          </button>
        }
      />

      <div className="grid items-start gap-5 min-[1180px]:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="min-w-0 space-y-5">
          <SetupSection
            id="user-access"
            title="Permisos asignados"
            hint={
              access
                ? `${rows.length === 1 ? '1 asignado' : `${rows.length} asignados`} · Grupos y conjuntos que le dan acceso.`
                : 'Grupos y conjuntos que le dan acceso.'
            }
            actions={
              <button type="button" className={setupBtnPrimary} disabled={!access} onClick={() => setAssigning(true)}>
                <Plus className="size-4" aria-hidden="true" />
                Asignar
              </button>
            }
          >
            {accessFailed ? (
              <div role="alert" className="space-y-2 text-sm text-status-danger">
                <p>No pudimos cargar lo que tiene asignado.</p>
                <button type="button" className={setupBtn} onClick={onRetryAccess}>
                  Reintentar
                </button>
              </div>
            ) : !access ? (
              <p className="text-sm text-text-muted">Cargando permisos…</p>
            ) : rows.length === 0 ? (
              <p className="flex flex-col items-center gap-1 rounded-lg border border-dashed border-border-strong bg-background p-7 text-center text-sm text-text-muted">
                <b className="text-text-main">Todavía no tiene permisos</b>
                Asignale un conjunto o un grupo para que pueda entrar a las apps.
              </p>
            ) : (
              <ul className="divide-y divide-border-subtle">
                {rows.map(({ kind, item }) => (
                  <li
                    key={`${kind}-${item.key}`}
                    className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 py-3 first:pt-0 last:pb-0"
                  >
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <b className="min-w-0 break-words text-sm font-semibold text-text-main">{item.label}</b>
                        <span
                          className={`rounded-full px-2 py-0.5 text-xs font-semibold ${
                            kind === 'group'
                              ? 'bg-primary-soft text-primary'
                              : 'border border-border-subtle bg-surface-alt text-text-muted'
                          }`}
                        >
                          {KIND[kind].label}
                        </span>
                      </div>
                      <p className="mt-0.5 text-sm text-text-muted">{plainLine(kind, item.key, access, ctx)}</p>
                    </div>
                    <SetupRowMenu
                      label={item.label}
                      items={[
                        {
                          label: 'Ver',
                          icon: ExternalLink,
                          onSelect: () => router.push(`${KIND[kind].href}?key=${encodeURIComponent(item.key)}`),
                        },
                        { label: 'Quitar', icon: Minus, danger: true, onSelect: () => void revoke(kind, item) },
                      ]}
                    />
                  </li>
                ))}
              </ul>
            )}
          </SetupSection>

          {accessFailed ? null : (
            <AbilitiesSection
              hint="La suma de todo lo que tiene asignado, menos las excepciones de sus grupos."
              abilities={abilities}
              emptyText="Todavía no puede hacer nada en la plataforma."
              onRetry={
                objectCatalog.isError || tabCatalog.isError || actionsFailed(vantios)
                  ? () => {
                      void objectCatalog.refetch();
                      void tabCatalog.refetch();
                      void vantios.refetch();
                    }
                  : undefined
              }
            />
          )}
        </div>

        <ProfilePanel
          user={user}
          isSelf={isSelf}
          pendingEmail={pendingEmail}
          busy={busy === 'sessions' || busy === 'state' || busy === 'login-as'}
          onRename={() => setRenaming(true)}
          onChangeEmail={() => setChangingEmail(true)}
          invitation={invitation}
          linkBusy={busy === 'link'}
          onSendLink={() => void sendLink()}
          onRevokeSessions={() => void revokeSessions()}
          onDeactivate={() => void setActive(false)}
          onReactivate={() => void setActive(true)}
          onLoginAs={canLoginAs ? () => void loginAs() : undefined}
        />
      </div>

      {assigning && access ? (
        <AssignModal
          options={{ set: optionsFor('set', held.sets), group: optionsFor('group', held.groups) }}
          busy={busy === 'set-add' || busy === 'group-add'}
          onAssign={(kind, option) => void assign(kind, option)}
          onClose={() => setAssigning(false)}
        />
      ) : null}
      {renaming ? (
        <RenameUserModal
          user={user}
          onClose={() => setRenaming(false)}
          onRenamed={(renamed, displayName) => {
            setRenaming(false);
            onChanged();
            toast({ title: `Guardamos el nombre de ${renamed.email}: ${displayName}`, type: 'success' });
          }}
        />
      ) : null}
      {changingEmail ? (
        <ChangeEmailModal
          user={user}
          onClose={() => setChangingEmail(false)}
          onRequested={(newEmail) => {
            setChangingEmail(false);
            setPendingEmail(newEmail);
            toast({ title: `Le mandamos el enlace a ${newEmail}`, type: 'success' });
          }}
        />
      ) : null}
      {dialog}
    </div>
  );
}
