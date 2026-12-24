'use client';

import React, { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Breakable } from './Breakable';
import type { MySession } from '@vantegrate/api-types';
import { SESSIONS_KEY, closeOtherSessions, closeSession, fetchSessions } from '@/core/account/client';
import { whenWords } from '@/core/account/when';
import { useLogout } from '@/core/auth/useLogout';
import { useConfirm } from '@/core/components/ui/ConfirmDialog';
import DataTable, { type DataTableColumn } from '@/core/components/ui/DataTable';
import StatusBadge from '@/core/components/ui/StatusBadge';
import { useToast } from '@/core/components/ui/Toast';
import { userMessage } from '@/core/lib/errors/userError';
import type { SetupApiError } from '@/core/setup/permissions/types';
import { SetupList, SetupRowCard, setupBtn } from '@/core/setup/components/ui';
import { LoadFailure } from '@/core/setup/components/ui/LoadFailure';

const device = (s: MySession) => s.device ?? 'Dispositivo desconocido';
const address = (s: MySession) => (s.address ? <Breakable text={s.address} /> : 'Dirección desconocida');
const activity = (s: MySession) => (s.current ? 'Ahora' : whenWords(s.lastSeenAt));

/** «Dónde está abierta»: the open sessions, the current one first, and the ways to close them. */
export function SessionsBox() {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const { showConfirm, dialog } = useConfirm();
  const logout = useLogout();
  const [busy, setBusy] = useState<string | null>(null);
  const query = useQuery({ queryKey: SESSIONS_KEY, queryFn: ({ signal }) => fetchSessions(signal) });

  /** Takes the closed ones off at once and reads again; no answer asked before the change is kept. */
  const closed = async (still: (s: MySession) => boolean) => {
    await queryClient.cancelQueries({ queryKey: SESSIONS_KEY });
    queryClient.setQueryData(SESSIONS_KEY, (old: { sessions: MySession[] } | undefined) =>
      old ? { sessions: old.sessions.filter(still) } : old,
    );
    void queryClient.invalidateQueries({ queryKey: SESSIONS_KEY });
  };

  const close = async (session: MySession) => {
    if (session.current) {
      const ok = await showConfirm({
        title: 'Cerrar esta sesión',
        description: 'Vas a salir de Vantegrate en este dispositivo.',
        message: 'Para volver vas a tener que ingresar de nuevo.',
        confirmLabel: 'Cerrar sesión',
      });
      // The normal sign-out: it also forgets the tabs of this browser.
      if (ok) await logout();
      return;
    }
    setBusy(session.id);
    try {
      await closeSession(session.id);
      await closed((s) => s.id !== session.id);
      toast({ title: 'Cerramos esa sesión.', type: 'success' });
    } catch (err) {
      if ((err as SetupApiError).status === 404) {
        await closed((s) => s.id !== session.id);
        toast({ title: 'Esa sesión ya estaba cerrada.', type: 'success' });
      } else {
        toast({ title: userMessage(err, 'No pudimos cerrar la sesión. Probá de nuevo.'), type: 'error' });
      }
    } finally {
      setBusy(null);
    }
  };

  const closeOthers = async () => {
    const ok = await showConfirm({
      title: 'Cerrar todas las demás',
      description: 'Esta sesión sigue abierta.',
      message: 'Se cierran tus sesiones en los otros dispositivos. Para volver a entrar van a tener que ingresar.',
      confirmLabel: 'Cerrar sesiones',
      destructive: true,
    });
    if (!ok) return;
    setBusy('others');
    try {
      const { closed: count } = await closeOtherSessions();
      await closed((s) => s.current);
      toast({
        title:
          count === 0
            ? 'No había otras sesiones abiertas.'
            : `Cerramos ${count} ${count === 1 ? 'sesión' : 'sesiones'}.`,
        type: 'success',
      });
    } catch (err) {
      toast({ title: userMessage(err, 'No pudimos cerrar las sesiones. Probá de nuevo.'), type: 'error' });
    } finally {
      setBusy(null);
    }
  };

  if (query.isPending) {
    return (
      <div data-setup-box="" aria-busy="true" className="min-h-56 rounded-xl border border-border-subtle bg-surface">
        <span className="sr-only">Cargando sesiones…</span>
      </div>
    );
  }
  if (!query.data) {
    return (
      <LoadFailure
        message={userMessage(query.error, 'No pudimos cargar dónde está abierta tu cuenta.')}
        busy={query.isFetching}
        onRetry={() => void query.refetch()}
      />
    );
  }
  const { sessions } = query.data;

  const action = (session: MySession) => (
    <button
      type="button"
      className={setupBtn}
      disabled={!!busy}
      aria-label={session.current ? 'Cerrar la sesión actual' : `Cerrar la sesión de ${device(session)}`}
      onClick={() => void close(session)}
    >
      Cerrar
    </button>
  );
  const mark = <StatusBadge status="primary">Esta sesión</StatusBadge>;

  const columns: DataTableColumn<MySession>[] = [
    {
      key: 'device',
      header: 'Dispositivo',
      minWidth: 168,
      cellClassName: '!whitespace-normal font-semibold text-text-main',
      cell: device,
    },
    { key: 'address', header: 'Dirección', width: 144, cellClassName: '!whitespace-normal text-text-muted', cell: address },
    { key: 'activity', header: 'Última actividad', width: 168, cellClassName: 'text-text-muted', cell: activity },
    {
      key: 'actions',
      header: 'Acciones',
      headerNode: <span className="sr-only">Acciones</span>,
      width: 216,
      align: 'right',
      cell: (session) => (
        <div className="flex items-center justify-end gap-2">
          {session.current ? mark : null}
          {action(session)}
        </div>
      ),
    },
  ];

  return (
    <>
      <SetupList label="Sesiones abiertas">
        <DataTable
          rows={sessions}
          columns={columns}
          rowKey={(s) => s.id}
          ariaLabel="Sesiones abiertas"
          renderMobileCard={(s) => (
            <SetupRowCard
              dense
              title={device(s)}
              lines={[address(s), activity(s), s.current ? mark : null]}
              aside={action(s)}
            />
          )}
        />
        {sessions.some((s) => !s.current) ? (
          <div className="border-t border-border-subtle px-4 py-3 sm:px-5">
            <button type="button" className={`${setupBtn} max-sm:w-full`} disabled={!!busy} onClick={() => void closeOthers()}>
              Cerrar todas las demás
            </button>
          </div>
        ) : null}
      </SetupList>
      {dialog}
    </>
  );
}
