'use client';

import React, { useId, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useToast } from '@/core/components/ui/Toast';
import { renameSelf } from '@/core/account/client';
import {
  DISPLAY_NAME_INVALID_MESSAGE,
  DISPLAY_NAME_MAX,
  validDisplayName,
} from '@/core/account/displayName';
import { SetupField, setupBtnPrimary, setupInput } from '@/core/setup/components/ui';
import type { SetupApiError } from '@/core/setup/permissions/types';

/** Editable name inside «Datos personales» (user-profile S2/S3); it is the name shown in the user menu. */
export function DisplayNameForm({ initialName }: { initialName: string }) {
  const id = useId();
  const router = useRouter();
  const { toast } = useToast();
  const [saved, setSaved] = useState(initialName);
  const [name, setName] = useState(initialName);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const valid = validDisplayName(name);
  const canSave = valid !== null && valid !== saved && !loading;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (valid === null) {
      setError(DISPLAY_NAME_INVALID_MESSAGE);
      return;
    }
    if (!canSave) return;
    setLoading(true);
    try {
      const res = await renameSelf(valid);
      setSaved(res.displayName);
      setName(res.displayName);
      toast({ title: 'Guardamos tu nombre', type: 'success' });
      // The (app) layout reads /me on the server: refresh it so the user menu shows the new name.
      router.refresh();
    } catch (err) {
      const e = err as SetupApiError;
      setError(
        e.status === 400
          ? DISPLAY_NAME_INVALID_MESSAGE
          : 'No se pudo guardar tu nombre. Intentá de nuevo.',
      );
    } finally {
      setLoading(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-4" noValidate>
      {error ? (
        <div
          role="alert"
          className="rounded-lg border border-status-danger/25 bg-status-danger-soft p-4 text-sm font-medium text-status-danger"
        >
          {error}
        </div>
      ) : null}
      <SetupField id={`${id}-name`} label="Nombre">
        {(aria) => (
          <input
            {...aria}
            type="text"
            autoComplete="name"
            value={name}
            maxLength={DISPLAY_NAME_MAX * 2}
            onChange={(e) => {
              setName(e.target.value);
              setError(null);
            }}
            className={setupInput}
          />
        )}
      </SetupField>
      <div className="-mx-4 flex justify-end border-t border-border-subtle px-4 pt-4 sm:-mx-5 sm:px-5">
        <button type="submit" aria-label="Guardar nombre" disabled={!canSave} className={`${setupBtnPrimary} max-sm:w-full`}>
          {loading ? 'Guardando…' : 'Guardar'}
        </button>
      </div>
    </form>
  );
}
