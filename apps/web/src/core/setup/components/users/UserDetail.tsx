'use client';

import React, { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { ArrowLeft, Plus } from 'lucide-react';
import type { AssignableUser } from '@vantegrate/api-types';
import { useToast } from '@/core/components/ui/Toast';
import { useConfirm } from '@/core/components/ui/ConfirmDialog';
import { useVantiosActions } from '@/core/modules/vantios/setup/VantiosActionGrantsPane';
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
import { abilitiesByApp, plainLine } from '../../users/abilities';
import { sendPasswordLink } from '../../users/client';
import type { CatalogContext } from '../permission-set-groups/grantPhrase';
import { SetupPageHeader, SetupSection, setupBtn, setupBtnPrimary } from '../ui';
import { AbilitiesCard } from './AbilitiesCard';
import { AssignModal, type AssignKind, type AssignOption } from './AssignModal';
import { RenameUserModal } from '../RenameUserModal';
import { PermissionRowMenu } from './PermissionRowMenu';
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

/** One user in two columns: what they hold (left) and who they are and how they get in (right). */
export function UserDetail({
  user,
  access,
  accessFailed,
  onRetryAccess,
  onBack,
  onRenamed,
}: {
  user: AssignableUser;
  access: UserAccess | undefined;
  accessFailed: boolean;
  onRetryAccess: () => void;
  onBack: () => void;
  /** The name was saved: the caller refreshes the users list. */
  onRenamed: () => void;
}) {
  const queryClient = useQueryClient();
  const router = useRouter();
  const { toast } = useToast();
  const { showConfirm, dialog } = useConfirm();
  const [busy, setBusy] = useState<string | null>(null);
  const [assigning, setAssigning] = useState(false);
  const [renaming, setRenaming] = useState(false);

  const held = access?.byUser[user.id] ?? NO_ACCESS;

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
  const abilities = access && catalogsSettled ? abilitiesByApp(held.sets, held.groups, access, ctx) : null;

  return (
    <div className="space-y-6">
      <SetupPageHeader
        crumbs={[
          { label: 'Configuración', href: '/setup' },
          { label: 'Personas y acceso' },
          { label: 'Usuarios' },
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
                    <PermissionRowMenu
                      label={item.label}
                      onView={() => router.push(`${KIND[kind].href}?key=${encodeURIComponent(item.key)}`)}
                      onRemove={() => void revoke(kind, item)}
                    />
                  </li>
                ))}
              </ul>
            )}
          </SetupSection>

          <AbilitiesCard apps={abilities} loading={!!access && !catalogsSettled} />
        </div>

        <ProfilePanel user={user} onRename={() => setRenaming(true)} linkBusy={busy === 'link'} onSendLink={() => void sendLink()} />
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
            onRenamed();
            toast({ title: `Guardamos el nombre de ${renamed.email}: ${displayName}`, type: 'success' });
          }}
        />
      ) : null}
      {dialog}
    </div>
  );
}
