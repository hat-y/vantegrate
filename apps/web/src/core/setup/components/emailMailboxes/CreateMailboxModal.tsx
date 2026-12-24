'use client';

import React, { useId, useState } from 'react';
import type { EmailMailboxDto } from '@vantegrate/api-types';
import { DraftModal } from '../ui/DraftModal';
import {
  EmailMailboxApiError,
  createEmailMailbox,
  mailboxErrorMessage,
} from '../../emailMailboxes/client';
import { SetupField, setupBtn, setupBtnPrimary, setupInput } from '../ui';
import { EMAIL_PATTERN, KEY_PATTERN, PURPOSES } from './shared';

const keyFrom = (value: string) =>
  value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 31);

/** «Nueva casilla»: key, name, destination and an optional own address. */
export function CreateMailboxModal({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: (created: EmailMailboxDto) => void;
}) {
  const formId = useId();
  const [name, setName] = useState('');
  const [key, setKey] = useState('');
  const [keyEdited, setKeyEdited] = useState(false);
  const [purpose, setPurpose] = useState<string>(PURPOSES[0].value);
  const [ownAddress, setOwnAddress] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [pending, setPending] = useState(false);

  const dirty = Boolean(name || key || ownAddress) || purpose !== PURPOSES[0].value;

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (pending) return;
    const cleanName = name.trim();
    const own = ownAddress.trim();
    const next: Record<string, string> = {};
    if (!cleanName) next['/name'] = 'El nombre es obligatorio.';
    if (!KEY_PATTERN.test(key)) {
      next['/key'] = 'Usá minúsculas, números o guiones (hasta 31 caracteres).';
    }
    if (own && !EMAIL_PATTERN.test(own)) next['/ownAddress'] = 'No es una dirección de correo válida.';
    setFieldErrors(next);
    setError(null);
    if (Object.keys(next).length > 0) return;
    setPending(true);
    try {
      onCreated(
        await createEmailMailbox({ key, name: cleanName, purpose, ...(own ? { ownAddress: own } : {}) }),
      );
    } catch (e) {
      if (e instanceof EmailMailboxApiError && e.fields.length > 0) {
        setFieldErrors(Object.fromEntries(e.fields.map((f) => [f.pointer, f.detail])));
      } else if (e instanceof EmailMailboxApiError && e.code === 'EMAIL_MAILBOX_KEY_TAKEN') {
        setFieldErrors({ '/key': mailboxErrorMessage(e) });
      } else if (e instanceof EmailMailboxApiError && e.code === 'EMAIL_ADDRESS_TAKEN') {
        setFieldErrors({ '/ownAddress': mailboxErrorMessage(e) });
      } else {
        setError(mailboxErrorMessage(e));
      }
      setPending(false);
    }
  };

  return (
    <DraftModal
      dirty={dirty && !pending}
      onClose={pending ? () => {} : onClose}
      title="Nueva casilla"
      description="Tiene su propia dirección para que reenvíes tus correos."
      footer={() => (
        <>
          <button type="button" className={setupBtn} onClick={onClose} disabled={pending}>
            Cancelar
          </button>
          <button
            type="submit"
            form={formId}
            className={setupBtnPrimary}
            disabled={pending}
            aria-busy={pending}
          >
            {pending ? 'Creando…' : 'Crear casilla'}
          </button>
        </>
      )}
    >
      <form id={formId} onSubmit={submit} noValidate className="space-y-4 py-1">
        {error ? (
          <div
            role="alert"
            className="rounded-lg border border-status-danger/25 bg-status-danger-soft p-3 text-sm font-medium text-status-danger"
          >
            {error}
          </div>
        ) : null}
        <SetupField id={`${formId}-name`} label="Nombre" error={fieldErrors['/name']}>
          {(aria) => (
            <input
              {...aria}
              type="text"
              autoComplete="off"
              maxLength={80}
              value={name}
              disabled={pending}
              placeholder="Ej.: Facturas de proveedores"
              onChange={(e) => {
                setName(e.target.value);
                if (!keyEdited) setKey(keyFrom(e.target.value));
              }}
              className={setupInput}
            />
          )}
        </SetupField>
        <SetupField
          id={`${formId}-key`}
          label="Clave"
          hint="Forma parte de la dirección. Minúsculas, números y guiones; después no se cambia."
          error={fieldErrors['/key']}
        >
          {(aria) => (
            <input
              {...aria}
              type="text"
              autoComplete="off"
              spellCheck={false}
              maxLength={31}
              value={key}
              disabled={pending}
              placeholder="facturas"
              onChange={(e) => {
                setKey(e.target.value);
                setKeyEdited(true);
              }}
              className={`${setupInput} font-mono text-xs`}
            />
          )}
        </SetupField>
        <SetupField id={`${formId}-purpose`} label="A dónde van los adjuntos" error={fieldErrors['/purpose']}>
          {(aria) => (
            <select
              {...aria}
              value={purpose}
              disabled={pending}
              onChange={(e) => setPurpose(e.target.value)}
              className={setupInput}
            >
              {PURPOSES.map((p) => (
                <option key={p.value} value={p.value}>
                  {p.label}
                </option>
              ))}
            </select>
          )}
        </SetupField>
        <SetupField
          id={`${formId}-own`}
          label="Tu dirección (opcional)"
          hint="La casilla de tu empresa desde la que reenviás."
          error={fieldErrors['/ownAddress']}
        >
          {(aria) => (
            <input
              {...aria}
              type="email"
              autoComplete="off"
              maxLength={254}
              value={ownAddress}
              disabled={pending}
              placeholder="facturas@tuempresa.com"
              onChange={(e) => setOwnAddress(e.target.value)}
              className={setupInput}
            />
          )}
        </SetupField>
      </form>
    </DraftModal>
  );
}
