'use client';

import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { accessChanged, groupPeopleKey, setPeopleKey } from '../../queryKeys';
import { useToast } from '@/core/components/ui/Toast';
import { userMessage } from '@/core/lib/errors/userError';
import {
  grantPermissionSetGroupToUser,
  grantPermissionSetToUser,
  revokePermissionSetFromUser,
  revokePermissionSetGroupFromUser,
} from '../../permissions/client';
import type { AssignableUserDto } from '../../permissions/types';
import { plural } from '../permission-sets/permissionSetMeta';

const API = {
  set: { grant: grantPermissionSetToUser, revoke: revokePermissionSetFromUser },
  group: { grant: grantPermissionSetGroupToUser, revoke: revokePermissionSetGroupFromUser },
} as const;

export const nameOf = (u: AssignableUserDto) => u.displayName || u.email;

/**
 * Assigning and removing people of a set or a group. Each change acts at once; when only the refresh
 * of the list fails, the change is still reported as done.
 */
export function usePeopleActions({
  kind,
  itemKey,
  itemLabel,
  refetch,
}: {
  kind: 'set' | 'group';
  itemKey: string;
  itemLabel: string;
  refetch: () => Promise<{ isError: boolean }>;
}) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const api = API[kind];
  const [busy, setBusy] = useState(false);

  const refresh = async () => {
    const listed = await refetch();
    accessChanged(queryClient, kind === 'set' ? setPeopleKey(itemKey) : groupPeopleKey(itemKey));
    if (listed.isError) {
      toast({
        title: 'No pudimos actualizar la lista.',
        description: 'El cambio se hizo. Recargá la página para verla al día.',
        type: 'error',
      });
    }
  };

  const one = async (action: 'assign' | 'revoke', u: AssignableUserDto): Promise<boolean> => {
    setBusy(true);
    const assigning = action === 'assign';
    try {
      await (assigning ? api.grant : api.revoke)(u.id, itemKey);
    } catch (err) {
      toast({
        title: userMessage(err, `No se pudo ${assigning ? 'asignar' : 'quitar'} a ${nameOf(u)}.`),
        type: 'error',
      });
      setBusy(false);
      return false;
    }
    toast({
      title: `Le ${assigning ? 'asignaste' : 'quitaste'} «${itemLabel}» a ${nameOf(u)}.`,
      type: 'success',
    });
    await refresh();
    setBusy(false);
    return true;
  };

  const bulk = async (action: 'assign' | 'revoke', targets: AssignableUserDto[]) => {
    setBusy(true);
    try {
      let ok = 0;
      const failures: string[] = [];
      for (const u of targets) {
        try {
          await (action === 'assign' ? api.grant : api.revoke)(u.id, itemKey);
          ok += 1;
        } catch {
          failures.push(nameOf(u));
        }
      }
      if (failures.length === 0) {
        toast({
          title: `Le ${action === 'assign' ? 'asignaste' : 'quitaste'} «${itemLabel}» a ${plural(ok, 'persona', 'personas')}.`,
          type: 'success',
        });
      } else {
        toast({
          title: `Se ${action === 'assign' ? 'asignó' : 'quitó'} a ${ok} de ${targets.length}.`,
          description: `Falló con: ${failures.slice(0, 3).join(', ')}${failures.length > 3 ? '…' : ''}.`,
          type: 'error',
        });
      }
      if (ok > 0) await refresh();
    } catch (err) {
      toast({ title: userMessage(err, 'No se pudo completar la acción. Reintentá.'), type: 'error' });
    } finally {
      setBusy(false);
    }
  };

  return {
    busy,
    assign: (u: AssignableUserDto) => one('assign', u),
    revoke: (u: AssignableUserDto) => one('revoke', u),
    bulk,
  };
}
