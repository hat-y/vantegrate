'use client';

import React, { useId, useState } from 'react';
import type { AssignableUser } from '@vantegrate/api-types';
import Modal from '@/core/components/ui/Modal';
import { DISPLAY_NAME_INVALID_MESSAGE, validDisplayName } from '@/core/account/displayName';
import type { SetupApiError } from '../permissions/types';
import { renameUser } from '../users/client';
import { setupBtn, setupBtnPrimary, setupInput } from './ui';

const LABEL_CLASS = 'mb-1 block text-sm font-semibold text-text-main';

export interface RenameUserModalProps {
  user: AssignableUser;
  onClose: () => void;
  /** The name was saved; `displayName` is the stored (trimmed) value. */
  onRenamed: (user: AssignableUser, displayName: string) => void;
}

/** «Editar nombre» (user-profile S2): an administrator renames a user of their tenant. */
export function RenameUserModal({ user, onClose, onRenamed }: RenameUserModalProps) {
  const formId = useId();
  const [name, setName] = useState(user.displayName);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (pending) return;
    const valid = validDisplayName(name);
    if (valid === null) {
      setError(DISPLAY_NAME_INVALID_MESSAGE);
      return;
    }
    setError(null);
    setPending(true);
    try {
      const saved = await renameUser(user.id, valid);
      onRenamed(user, saved.displayName);
    } catch (err) {
      const e = err as SetupApiError;
      setError(
        e.status === 400
          ? DISPLAY_NAME_INVALID_MESSAGE
          : e.status === 404
            ? 'El usuario ya no existe.'
            : 'No se pudo guardar el nombre. Intentá de nuevo.',
      );
    } finally {
      setPending(false);
    }
  };

  const footer = (
    <div className="flex items-center justify-end gap-3 [&>button]:max-sm:flex-1">
      <button
        type="button"
        onClick={onClose}
        disabled={pending}
        className={setupBtn}
      >
        Cancelar
      </button>
      <button
        type="submit"
        form={formId}
        disabled={pending}
        aria-busy={pending}
        className={setupBtnPrimary}
      >
        {pending ? 'Guardando…' : 'Guardar nombre'}
      </button>
    </div>
  );

  return (
    <Modal
      open
      onClose={pending ? () => {} : onClose}
      title="Editar nombre"
      description={`Cambia el nombre con el que se muestra a ${user.email}. El cambio queda auditado.`}
      size="sm"
      footer={footer}
    >
      <form id={formId} onSubmit={submit} className="space-y-4 py-1" noValidate>
        {error ? (
          <div
            role="alert"
            className="p-3 bg-status-danger-soft border border-status-danger/25 text-status-danger text-sm rounded-lg font-medium"
          >
            {error}
          </div>
        ) : null}
        <div>
          <label htmlFor={`${formId}-name`} className={LABEL_CLASS}>
            Nombre
          </label>
          <input
            id={`${formId}-name`}
            type="text"
            autoComplete="off"
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              setError(null);
            }}
            className={setupInput}
          />
        </div>
      </form>
    </Modal>
  );
}
