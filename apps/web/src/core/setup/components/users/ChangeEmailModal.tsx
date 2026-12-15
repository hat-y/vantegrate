'use client';

import React, { useId, useState } from 'react';
import type { AssignableUser } from '@vantegrate/api-types';
import Modal from '@/core/components/ui/Modal';
import type { SetupApiError } from '../../permissions/types';
import { changeUserEmail } from '../../users/client';
import { setupBtn, setupBtnPrimary, setupInput } from '../ui';

const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const INVALID_EMAIL_MESSAGE = 'Escribí un correo válido.';
export const SAME_EMAIL_MESSAGE = 'Ese ya es su correo actual.';

/** What the admin reads for each way the change can be refused; never a code, never the server's text. */
export function emailChangeMessage(err: unknown): string {
  switch ((err as SetupApiError).code) {
    case 'EMAIL_IN_USE':
      return 'Ese correo ya lo usa otra persona de la organización.';
    case 'EMAIL_NOT_SENT':
      return 'No pudimos enviar el correo. Probá de nuevo en unos minutos.';
    case 'USER_INACTIVE':
      return 'Está inactivo: primero reactivalo para cambiarle el email.';
    case 'USER_NOT_FOUND':
      return 'Esa persona ya no existe.';
    case 'VALIDATION_ERROR':
      return INVALID_EMAIL_MESSAGE;
    default:
      return 'No pudimos pedir el cambio. Probá de nuevo.';
  }
}

/**
 * «Cambiar email» (user-admin S2): the new address gets a confirmation link and the current one a
 * notice; the person keeps logging in with the current email until the new one is confirmed.
 */
export function ChangeEmailModal({
  user,
  onClose,
  onRequested,
}: {
  user: AssignableUser;
  onClose: () => void;
  /** The backend accepted the request for `newEmail`. */
  onRequested: (newEmail: string) => void;
}) {
  const formId = useId();
  const [email, setEmail] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (pending) return;
    const next = email.trim();
    if (!EMAIL_SHAPE.test(next)) return setError(INVALID_EMAIL_MESSAGE);
    if (next.toLowerCase() === user.email.toLowerCase()) return setError(SAME_EMAIL_MESSAGE);
    setError(null);
    setPending(true);
    try {
      const saved = await changeUserEmail(user.id, next);
      onRequested(saved.newEmail);
    } catch (err) {
      setError(emailChangeMessage(err));
    } finally {
      setPending(false);
    }
  };

  return (
    <Modal
      open
      onClose={pending ? () => {} : onClose}
      title="Cambiar email"
      description={`Pide el cambio de correo de ${user.displayName}. No cambia hasta que confirme el nuevo.`}
      size="sm"
      footer={
        <div className="flex items-center justify-end gap-3">
          <button type="button" className={setupBtn} onClick={onClose} disabled={pending}>
            Cancelar
          </button>
          <button type="submit" form={formId} className={setupBtnPrimary} disabled={pending} aria-busy={pending}>
            {pending ? 'Enviando…' : 'Enviar enlace'}
          </button>
        </div>
      }
    >
      <form id={formId} onSubmit={submit} className="space-y-4 py-1" noValidate>
        <p className="text-sm text-text-muted">
          Le avisamos al correo actual y tiene que confirmar el nuevo antes de usarlo para entrar.
        </p>
        {error ? (
          <div
            role="alert"
            className="rounded-lg border border-status-danger/25 bg-status-danger-soft p-3 text-sm font-medium text-status-danger"
          >
            {error}
          </div>
        ) : null}
        <div>
          <label htmlFor={`${formId}-email`} className="mb-1.5 block text-xs font-semibold uppercase tracking-wider text-text-muted">
            Nuevo correo electrónico
          </label>
          <input
            id={`${formId}-email`}
            type="email"
            autoComplete="off"
            value={email}
            onChange={(e) => {
              setEmail(e.target.value);
              setError(null);
            }}
            className={setupInput}
          />
        </div>
      </form>
    </Modal>
  );
}
