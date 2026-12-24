'use client';

import React, { useId, useState } from 'react';
import type { ChangeEmailResponse } from '@vantegrate/api-types';
import { requestEmailChange } from '@/core/account/client';
import Modal from '@/core/components/ui/Modal';
import { userMessage } from '@/core/lib/errors/userError';
import type { SetupApiError } from '@/core/setup/permissions/types';
import { SetupField, setupBtn, setupBtnPrimary, setupInput } from '@/core/setup/components/ui';
import { Breakable } from './Breakable';

const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const INVALID_EMAIL = 'Escribí un correo válido.';

/** What a person reads when a change of their own email is refused. */
export function emailChangeMessage(err: unknown): string {
  switch ((err as SetupApiError).code) {
    case 'EMAIL_IN_USE':
      return 'Ese correo ya lo usa otra persona de la organización.';
    case 'EMAIL_NOT_SENT':
      return 'No pudimos enviar el correo. Probá de nuevo en unos minutos.';
    case 'VALIDATION_ERROR':
      return INVALID_EMAIL;
    default:
      // A wrong password, too many attempts, nothing pending: the server says which, in Spanish.
      return userMessage(err, 'No pudimos pedir el cambio. Probá de nuevo.');
  }
}

/** «Cambiar correo» for one's own account: the password, the new address and what confirming does. */
export function EmailWindow({
  email,
  onClose,
  onRequested,
}: {
  email: string;
  onClose: () => void;
  onRequested: (change: ChangeEmailResponse) => Promise<void>;
}) {
  const id = useId();
  const [newEmail, setNewEmail] = useState('');
  const [password, setPassword] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (sending) return;
    const next = newEmail.trim();
    if (!EMAIL_SHAPE.test(next)) return setError(INVALID_EMAIL);
    if (next.toLowerCase() === email.toLowerCase()) return setError('Ese ya es tu correo actual.');
    if (!password) return setError('Escribí tu contraseña.');
    setError(null);
    setSending(true);
    try {
      await onRequested(await requestEmailChange({ newEmail: next, password }));
    } catch (err) {
      setError(emailChangeMessage(err));
      setSending(false);
    }
  };

  return (
    <Modal
      open
      onClose={sending ? () => {} : onClose}
      title="Cambiar correo"
      description="Hasta que confirmes el nuevo, seguís entrando con el actual."
      size="sm"
      mobileSheet
      footer={
        <div className="flex items-center justify-end gap-2 max-sm:[&>button]:flex-1">
          <button type="button" className={setupBtn} onClick={onClose} disabled={sending}>
            Cancelar
          </button>
          <button type="submit" form={id} className={setupBtnPrimary} disabled={sending} aria-busy={sending}>
            {sending ? 'Enviando…' : 'Enviar enlace'}
          </button>
        </div>
      }
    >
      <form id={id} onSubmit={submit} className="space-y-4 py-1" noValidate>
        {error ? (
          <p role="alert" className="rounded-lg border border-status-danger/25 bg-status-danger-soft p-3 text-sm font-semibold text-status-danger">
            {error}
          </p>
        ) : null}
        <p className="text-sm text-text-muted">
          Correo actual
          <span className="block text-base text-text-main [overflow-wrap:anywhere]">
            <Breakable text={email} />
          </span>
        </p>
        <SetupField id={`${id}-email`} label="Correo nuevo" hint="Ahí te mandamos un enlace para confirmarlo. Vence en 24 horas.">
          {(aria) => (
            <input
              {...aria}
              type="email"
              autoComplete="email"
              value={newEmail}
              onChange={(e) => {
                setNewEmail(e.target.value);
                setError(null);
              }}
              className={setupInput}
            />
          )}
        </SetupField>
        <SetupField id={`${id}-password`} label="Tu contraseña" hint="Para saber que sos vos. También te avisamos al correo actual.">
          {(aria) => (
            <input
              {...aria}
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
                setError(null);
              }}
              className={setupInput}
            />
          )}
        </SetupField>
        <p className="rounded-lg bg-status-warning-soft p-3 text-sm text-text-main">
          Al confirmarlo se cierran todas tus sesiones, también esta, y vas a tener que ingresar de nuevo con el correo
          nuevo.
        </p>
      </form>
    </Modal>
  );
}
