'use client';

import React, { useId, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { UserPlus } from 'lucide-react';
import type { InviteUserResponse } from '@vantegrate/api-types';
import Modal from '@/core/components/ui/Modal';
import { listPermissionSets } from '../permissions/client';
import { fieldErrorFor, type SetupApiError } from '../permissions/types';
import { inviteUser } from '../users/client';
import { setupInput } from './ui';

const LABEL_CLASS = 'block text-sm font-semibold text-text-main mb-1';

export const DUPLICATE_EMAIL_MESSAGE = 'Ya existe un usuario con ese correo.';
export const EMAIL_NOT_SENT_MESSAGE =
  'Creamos el usuario pero no pudimos enviar el correo. Probá «Reenviar invitación».';

export interface NewUserModalProps {
  open: boolean;
  onClose: () => void;
  /** The user was created and the invitation went out. */
  onInvited: (user: InviteUserResponse) => void;
  /** The user was created but the email could not be sent (503 `EMAIL_NOT_SENT`). */
  onSavedWithoutEmail: () => void;
}

/**
 * «Nuevo usuario» (user-onboarding S1): name, email and permission sets. No password: the person
 * gets an email with a link to create it. A form of its own, not `EntityFormModal`: that one
 * edits records of an object schema, and a user is not one.
 */
export function NewUserModal({ open, onClose, onInvited, onSavedWithoutEmail }: NewUserModalProps) {
  const formId = useId();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [chosen, setChosen] = useState<string[]>([]);
  const [sendNow, setSendNow] = useState(true);
  const [pending, setPending] = useState(false);
  const [emailError, setEmailError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  const available = useQuery({
    queryKey: ['setup', 'permission-sets'],
    queryFn: listPermissionSets,
    enabled: open,
    retry: false,
  });

  const toggle = (value: string) =>
    setChosen((prev) => (prev.includes(value) ? prev.filter((k) => k !== value) : [...prev, value]));

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (pending) return;
    setEmailError(null);
    setFormError(null);
    setPending(true);
    try {
      const user = await inviteUser({
        name: name.trim(),
        email: email.trim(),
        permissionSetKeys: chosen,
        // Omitted when it goes out (the default), so the request is the one it always was.
        ...(sendNow ? {} : { sendInvitation: false }),
      });
      onInvited(user);
    } catch (err) {
      const e = err as SetupApiError;
      if (e.code === 'EMAIL_NOT_SENT') {
        onSavedWithoutEmail();
      } else if (e.status === 409) {
        setEmailError(DUPLICATE_EMAIL_MESSAGE);
      } else {
        const onEmail = fieldErrorFor(e, '/email');
        if (onEmail) setEmailError(onEmail);
        else setFormError(e.message || 'No se pudo crear el usuario. Intentá de nuevo.');
      }
    } finally {
      setPending(false);
    }
  };

  const footer = (
    <div className="flex items-center justify-end gap-3">
      <button
        type="button"
        onClick={onClose}
        disabled={pending}
        className="px-4 py-2.5 text-sm font-semibold text-text-muted hover:text-text-main hover:bg-surface rounded-md disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
      >
        Cancelar
      </button>
      <button
        type="submit"
        form={formId}
        disabled={pending}
        aria-busy={pending}
        className="inline-flex items-center gap-2 px-5 py-2.5 bg-primary text-white rounded-md text-sm font-semibold shadow-modal hover:bg-primary/90 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 focus-visible:ring-offset-2"
      >
        <UserPlus className="size-4" aria-hidden="true" />
        {pending ? (sendNow ? 'Enviando invitación…' : 'Creando usuario…') : sendNow ? 'Crear e invitar' : 'Crear usuario'}
      </button>
    </div>
  );

  return (
    <Modal
      open={open}
      onClose={pending ? () => {} : onClose}
      title="Nuevo usuario"
      description="Le enviamos un correo con un enlace para que cree su contraseña. Vos no ves ni elegís ninguna contraseña."
      size="md"
      footer={footer}
    >
      <form id={formId} onSubmit={submit} className="space-y-4 py-1">
        {formError ? (
          <div
            role="alert"
            className="p-3 bg-status-danger-soft border border-status-danger/25 text-status-danger text-sm rounded-lg font-medium"
          >
            {formError}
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
            onChange={(e) => setName(e.target.value)}
            className={setupInput}
            required
          />
        </div>
        <div>
          <label htmlFor={`${formId}-email`} className={LABEL_CLASS}>
            Correo electrónico
          </label>
          <input
            id={`${formId}-email`}
            type="email"
            autoComplete="off"
            value={email}
            onChange={(e) => {
              setEmail(e.target.value);
              setEmailError(null);
            }}
            aria-invalid={emailError ? true : undefined}
            aria-describedby={emailError ? `${formId}-email-error` : undefined}
            className={setupInput}
            required
          />
          {emailError ? (
            <p id={`${formId}-email-error`} className="mt-1 text-xs font-medium text-status-danger">
              {emailError}
            </p>
          ) : null}
        </div>
        <fieldset>
          <legend className={LABEL_CLASS}>Conjuntos de permisos</legend>
          {available.isPending ? (
            <p className="text-sm text-text-muted">Cargando conjuntos de permisos…</p>
          ) : available.isError ? (
            <p role="alert" className="text-sm text-status-danger">
              No se pudieron cargar los conjuntos de permisos. Podés crear el usuario y asignarlos después.
            </p>
          ) : available.data.length === 0 ? (
            <p className="text-sm text-text-muted">Todavía no hay conjuntos de permisos.</p>
          ) : (
            <ul className="max-h-48 space-y-1 overflow-y-auto rounded-lg border border-border-subtle p-2">
              {available.data.map(({ key: value, label }) => (
                <li key={value}>
                  <label className="flex min-h-9 cursor-pointer items-center gap-2 rounded-md px-2 text-sm text-text-main hover:bg-surface-alt">
                    <input
                      type="checkbox"
                      checked={chosen.includes(value)}
                      onChange={() => toggle(value)}
                      className="size-4 accent-primary"
                    />
                    {label}
                  </label>
                </li>
              ))}
            </ul>
          )}
        </fieldset>
        <div>
          <label className="flex min-h-9 cursor-pointer items-center gap-2 text-sm font-semibold text-text-main">
            <input
              type="checkbox"
              checked={sendNow}
              onChange={(e) => setSendNow(e.target.checked)}
              aria-describedby={`${formId}-send-hint`}
              className="size-4 accent-primary"
            />
            Enviar la invitación ahora
          </label>
          <p id={`${formId}-send-hint`} className="mt-1 text-xs text-text-muted">
            Si la desmarcás, podés probar el usuario con «Ver como» y mandarle la invitación después
          </p>
        </div>
      </form>
    </Modal>
  );
}
