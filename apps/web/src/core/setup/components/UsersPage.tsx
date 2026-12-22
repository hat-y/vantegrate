'use client';

import { userMessage } from '@/core/lib/errors/userError';
import React, { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { Plus } from 'lucide-react';
import type { AssignableUser } from '@vantegrate/api-types';
import { useToast } from '@/core/components/ui/Toast';
import { accessChanged, usersQuery } from '../queryKeys';
import { fetchInvitationStatus, invitationQueryKey } from '../users/client';
import type { SetupApiError } from '../permissions/types';
import { loadUserAccess, USER_ACCESS_QUERY_KEY } from '../users/access';
import { EMAIL_NOT_SENT_MESSAGE, NewUserModal } from './NewUserModal';
import { SetupBreadcrumbs } from './SetupBreadcrumbs';
import { SetupPageHeader, setupBtn, setupBtnPrimary } from './ui';
import { UserDetail } from './users/UserDetail';
import { UsersList } from './users/UsersList';

/** Search param that selects the person whose detail is open (linkable; back returns to the list). */
export const USER_PARAM = 'usuario';

/**
 * Setup → Personas y acceso → Usuarios. The list invites by email («Nuevo usuario») and opens a
 * person's detail through `?usuario=<id>`; the detail assigns and revokes sets and groups and
 * sends the password link. The list DTO does not say whether someone ever set a password, so
 * «Invitación pendiente» is not shown and one «Enviar enlace» covers both cases (the backend
 * picks invitation or recovery and the toast says which went out).
 */
export function UsersPage() {
  const queryClient = useQueryClient();
  const router = useRouter();
  const pathname = usePathname() ?? '';
  const searchParams = useSearchParams();
  const { toast } = useToast();
  const [creating, setCreating] = useState(false);

  const users = useQuery(usersQuery);
  const access = useQuery({ queryKey: USER_ACCESS_QUERY_KEY, queryFn: loadUserAccess, retry: false });
  const refresh = () => accessChanged(queryClient);
  // The only request of a person's page that is theirs alone: asked while the row is pointed at.
  const prefetch = (user: AssignableUser) =>
    void queryClient.prefetchQuery({
      queryKey: invitationQueryKey(user.id),
      queryFn: () => fetchInvitationStatus(user.id),
      retry: false,
      staleTime: 5_000,
    });

  const selectedId = searchParams?.get(USER_PARAM) ?? null;
  const open = (user: AssignableUser) =>
    router.push(`${pathname}?${USER_PARAM}=${encodeURIComponent(user.id)}`, { scroll: false });
  const backToList = () => router.push(pathname, { scroll: false });
  const selected = selectedId ? users.data?.find((u) => u.id === selectedId) : undefined;

  const forbidden = !!users.error && (users.error as SetupApiError).status === 403;

  const sharedAccess = {
    access: access.data,
    accessFailed: access.isError,
    onRetryAccess: () => void access.refetch(),
  };

  if (selectedId && users.isPending) {
    return (
      <div className="space-y-4" aria-busy="true">
        <SetupBreadcrumbs crumbs={[{ label: 'Usuarios', href: '/setup/administracion/users' }, { label: '' }]} />
        <span className="sr-only">Cargando usuario…</span>
        {/* The shape of the person's page: its panel and two rows of boxes. */}
        <div className="min-h-64 animate-pulse rounded-xl bg-surface-alt @[720px]/workspace:min-h-48" />
        <div className="min-h-80 animate-pulse rounded-xl bg-surface-alt @[720px]/workspace:min-h-56" />
        <div className="min-h-80 animate-pulse rounded-xl bg-surface-alt @[720px]/workspace:min-h-48" />
      </div>
    );
  }

  if (selectedId && users.data) {
    return selected ? (
      <UserDetail user={selected} {...sharedAccess} onChanged={refresh} />
    ) : (
      <div className="space-y-4">
        <p role="alert" className="rounded-xl border border-border-subtle bg-surface p-5 text-sm text-text-main">
          No encontramos a esa persona.
        </p>
        <button type="button" className={setupBtn} onClick={backToList}>
          Volver a usuarios
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <SetupPageHeader
        crumbs={[
          { label: 'Configuración', href: '/setup' },
          { label: 'Personas y acceso' },
          { label: 'Usuarios' },
        ]}
        title="Usuarios"
        description="Quién entra a Vantegrate."
        actions={
          <button type="button" className={setupBtnPrimary} onClick={() => setCreating(true)}>
            <Plus className="size-4" aria-hidden="true" />
            Nuevo usuario
          </button>
        }
      />

      {users.isPending ? (
        <div aria-busy="true" className="min-h-96 rounded-xl border border-border-subtle bg-surface">
          <span className="sr-only">Cargando usuarios…</span>
        </div>
      ) : forbidden ? (
        <p role="alert" className="rounded-xl border border-border-subtle bg-surface p-5 text-sm text-text-main">
          No tenés permiso para administrar usuarios.
        </p>
      ) : users.isError ? (
        <div role="alert" className="rounded-xl border border-status-danger/40 bg-status-danger/10 p-5 text-sm text-status-danger">
          <p>{userMessage(users.error, 'No se pudieron cargar los usuarios.')}</p>
          <button type="button" className={`${setupBtn} mt-3`} onClick={() => void users.refetch()}>
            Reintentar
          </button>
        </div>
      ) : (
        <UsersList users={users.data} {...sharedAccess} onOpen={open} onIntent={prefetch} />
      )}

      {creating ? (
        <NewUserModal
          open
          onClose={() => setCreating(false)}
          onInvited={(user) => {
            setCreating(false);
            refresh();
            toast({
              title:
                user.invitationSent === false
                  ? `Creamos a ${user.email} sin enviarle la invitación. Se la podés mandar desde su ficha.`
                  : `Le enviamos la invitación a ${user.email}`,
              type: 'success',
            });
          }}
          onSavedWithoutEmail={() => {
            setCreating(false);
            refresh();
            toast({ title: EMAIL_NOT_SENT_MESSAGE, type: 'error' });
          }}
        />
      ) : null}
    </div>
  );
}
