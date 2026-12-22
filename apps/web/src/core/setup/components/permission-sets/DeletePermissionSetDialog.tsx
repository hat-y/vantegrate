'use client';

import { userMessage } from '@/core/lib/errors/userError';
import React, { useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import Modal from '@/core/components/ui/Modal';
import { useToast } from '@/core/components/ui/Toast';
import { deletePermissionSet } from '../../permissions/client';
import type { PermissionSetDto, SetupApiError } from '../../permissions/types';
import { SetupField } from '../ui';
import { setupBtn, setupInput } from '../ui/controls';
import { plural } from './permissionSetMeta';
import { loadSetUsage, type SetUsage } from './usePermissionSetUsage';

export interface DeletePermissionSetDialogProps {
  /** The set to delete; `null` keeps the dialog closed. */
  set: PermissionSetDto | null;
  onClose: () => void;
  /** Called after the backend deleted the set (the toast is already shown). */
  onDeleted: (set: PermissionSetDto) => void;
  /** Offers «Clonalo primero» when given; the caller swaps this dialog for the clone modal. */
  onCloneFirst?: (set: PermissionSetDto) => void;
}

const dangerBtn =
  'inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-status-danger px-3 py-1 text-sm font-semibold text-white shadow-sm transition-colors hover:opacity-90 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-status-danger disabled:cursor-not-allowed disabled:bg-surface-alt disabled:text-text-muted disabled:opacity-100 disabled:shadow-none sm:min-h-9';

/**
 * «Eliminar» for a permission set. The backend deletes it even with people or groups (it removes
 * the assignments and takes it out of the groups); it only refuses with 409 `LAST_SETUP_MANAGER`.
 * Mount it with `key={set.key}` so each opening starts clean.
 */
export function DeletePermissionSetDialog(props: DeletePermissionSetDialogProps) {
  if (!props.set) return null;
  return <DeleteBody key={props.set.key} {...props} set={props.set} />;
}

type UsageState = { status: 'loading' } | { status: 'unknown' } | { status: 'ready'; usage: SetUsage };

function DeleteBody({
  set,
  onClose,
  onDeleted,
  onCloneFirst,
}: DeletePermissionSetDialogProps & { set: PermissionSetDto }) {
  const { toast } = useToast();
  // `gcTime: 0`: each opening asks who has it now.
  const lookup = useQuery({
    queryKey: ['setup', 'set-usage', set.key],
    queryFn: ({ client }) => loadSetUsage(set, client),
    retry: false,
    gcTime: 0,
  });
  const usage: UsageState = lookup.data
    ? { status: 'ready', usage: lookup.data }
    : lookup.isError
      ? { status: 'unknown' }
      : { status: 'loading' };
  const [typed, setTyped] = useState('');
  const [blocked, setBlocked] = useState(false);
  const [pending, setPending] = useState(false);
  const busy = useRef(false);

  const affected =
    usage.status === 'ready' ? (usage.usage.people ?? 0) > 0 || usage.usage.groups.length > 0 : usage.status === 'unknown';
  const mustType = affected;
  const nameOk = typed.trim() === set.label;
  const canDelete = usage.status !== 'loading' && !pending && (!mustType || nameOk);

  const run = async () => {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    try {
      await deletePermissionSet(set.key);
      const people = usage.status === 'ready' ? (usage.usage.people ?? 0) : 0;
      toast({
        title: `Eliminaste «${set.label}»`,
        description: people
          ? `${plural(people, 'persona ya no tiene', 'personas ya no tienen')} sus permisos.`
          : 'Ya no figura en la lista.',
        type: 'success',
      });
      onDeleted(set);
    } catch (err) {
      const e = err as Partial<SetupApiError> | null;
      if (e?.status === 409 && e.code === 'LAST_SETUP_MANAGER') {
        setBlocked(true);
      } else {
        toast({
          title: userMessage(err, 'No se pudo eliminar el conjunto. Intentá de nuevo.'),
          type: 'error',
          action: { label: 'Reintentar', onClick: () => void run() },
        });
      }
    } finally {
      busy.current = false;
      setPending(false);
    }
  };

  if (blocked) {
    return (
      <Modal
        open
        onClose={onClose}
        size="sm"
        title={`No se puede eliminar «${set.label}»`}
        description="El Setup se quedaría sin nadie que lo administre."
        footer={
          <div className="flex justify-end">
            <button type="button" onClick={onClose} className={setupBtn}>
              Cerrar
            </button>
          </div>
        }
      >
        <div className="space-y-2 py-1 text-sm text-text-main">
          <p>
            Es el único conjunto que da «Entrar al Setup» (<span className="font-mono">setup:manage</span>)
            a una persona activa. Si lo eliminás, nadie podría volver a entrar al Setup.
          </p>
          <p className="text-text-muted">
            Dale ese permiso a otro conjunto o a otra persona y volvé a intentar.
          </p>
        </div>
      </Modal>
    );
  }

  const groups = usage.status === 'ready' ? usage.usage.groups : [];
  const people = usage.status === 'ready' ? (usage.usage.people ?? 0) : 0;

  return (
    <Modal
      open
      onClose={onClose}
      size="sm"
      title={`Eliminar «${set.label}»`}
      description={
        mustType
          ? 'Se borra para todo el equipo y no hay vuelta atrás.'
          : 'Se borra y no hay vuelta atrás.'
      }
      footer={
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className={setupBtn}>
            Cancelar
          </button>
          <button type="button" onClick={() => void run()} disabled={!canDelete} className={dangerBtn}>
            Eliminar conjunto
          </button>
        </div>
      }
    >
      <div className="space-y-3 py-1 text-sm text-text-main">
        <p>
          Vas a eliminar <b>«{set.label}»</b>. Esto no se puede deshacer.
        </p>
        {usage.status === 'loading' ? (
          <p className="text-text-muted" role="status">
            Revisando quién lo tiene…
          </p>
        ) : usage.status === 'unknown' ? (
          <p className="rounded-lg border border-status-danger bg-surface-alt px-3 py-2">
            No pudimos comprobar quién lo tiene. Si hay personas o grupos, pierden estos permisos.
          </p>
        ) : mustType ? (
          <ul className="space-y-2 rounded-lg border border-status-danger bg-surface-alt px-3 py-2">
            {people > 0 ? (
              <li>
                <b>{plural(people, 'persona pierde', 'personas pierden')}</b> estos permisos. Si
                tienen otros conjuntos, siguen con esos.
              </li>
            ) : null}
            {groups.length > 0 ? (
              <li>
                Está en {groups.length === 1 ? 'el grupo' : 'los grupos'}{' '}
                {groups.map((g) => `«${g}»`).join(', ')}: se saca de ahí. El grupo no se borra.
              </li>
            ) : null}
            <li>Se borran sus permisos: datos, campos, pestañas y acciones.</li>
          </ul>
        ) : (
          <p className="text-text-muted">
            No lo tiene nadie ni está en ningún grupo, así que nadie pierde permisos.
          </p>
        )}
        {mustType ? (
          <>
            <SetupField id="ps-delete-confirm" label={`Para confirmar, escribí «${set.label}»`}>
              {(aria) => (
                <input
                  {...aria}
                  value={typed}
                  autoComplete="off"
                  onChange={(e) => setTyped(e.target.value)}
                  className={setupInput}
                />
              )}
            </SetupField>
            {onCloneFirst ? (
              <p className="text-text-muted">
                ¿Querés conservar estos permisos?{' '}
                <button
                  type="button"
                  onClick={() => onCloneFirst(set)}
                  className="inline-flex min-h-11 items-center font-semibold text-primary underline sm:min-h-6"
                >
                  Clonalo primero
                </button>
                .
              </p>
            ) : null}
          </>
        ) : null}
      </div>
    </Modal>
  );
}
