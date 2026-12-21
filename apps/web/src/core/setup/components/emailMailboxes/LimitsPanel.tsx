'use client';

import React, { useEffect, useId, useState } from 'react';
import type { EmailMailboxDto } from '@vantegrate/api-types';
import { useQueryClient } from '@tanstack/react-query';
import { useToast } from '@/core/components/ui/Toast';
import {
  EMAIL_MAILBOXES_QUERY_KEY,
  EmailMailboxApiError,
  mailboxErrorMessage,
  updateEmailMailbox,
} from '../../emailMailboxes/client';
import { SetupField, SetupSection, setupBtn, setupBtnPrimary, setupInput } from '../ui';
import { EMAIL_PATTERN, MIB, PURPOSES, formatMegabytes } from './shared';

/** A limit typed by a person: a whole number between 1 and the platform ceiling. */
function limitError(raw: string, ceiling: number, whole: boolean): string | undefined {
  const n = Number(raw.replace(',', '.'));
  if (raw.trim() === '' || !Number.isFinite(n)) return 'Ingresá un número.';
  if (whole && !Number.isInteger(n)) return 'Tiene que ser un número entero.';
  if (n < (whole ? 1 : 0.01) || n > ceiling) {
    const min = whole ? '1' : '0,01';
    return `Tiene que estar entre ${min} y ${new Intl.NumberFormat('es-AR').format(ceiling)} (el techo de la plataforma).`;
  }
  return undefined;
}

const mbText = (bytes: number) => String(bytes / MIB).replace('.', ',');

export function LimitsPanel({
  mailbox,
  onDirtyChange,
  removeAction,
}: {
  mailbox: EmailMailboxDto;
  onDirtyChange: (dirty: boolean) => void;
  /** «Eliminar casilla», given here instead of the page header when the page is narrow. */
  removeAction?: React.ReactNode;
}) {
  const formId = useId();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const ceilingMb = mailbox.platformMaxAttachmentBytes / MIB;
  const [name, setName] = useState(mailbox.name);
  const [purpose, setPurpose] = useState(mailbox.purpose);
  const [ownAddress, setOwnAddress] = useState(mailbox.ownAddress ?? '');
  const [maxAttachments, setMaxAttachments] = useState(String(mailbox.maxAttachments));
  const [maxMb, setMaxMb] = useState(mbText(mailbox.maxAttachmentBytes));
  const [serverErrors, setServerErrors] = useState<Record<string, string>>({});
  const [showErrors, setShowErrors] = useState(false);
  const [pending, setPending] = useState(false);

  const dirty =
    name !== mailbox.name ||
    purpose !== mailbox.purpose ||
    ownAddress !== (mailbox.ownAddress ?? '') ||
    maxAttachments !== String(mailbox.maxAttachments) ||
    maxMb !== mbText(mailbox.maxAttachmentBytes);
  useEffect(() => {
    onDirtyChange(dirty);
  }, [dirty, onDirtyChange]);

  const errors = {
    name: name.trim() ? undefined : 'El nombre es obligatorio.',
    ownAddress:
      ownAddress.trim() && !EMAIL_PATTERN.test(ownAddress.trim())
        ? 'No es una dirección de correo válida.'
        : undefined,
    maxAttachments: limitError(maxAttachments, mailbox.platformMaxAttachments, true),
    maxAttachmentBytes: limitError(maxMb, ceilingMb, false),
  };
  const err = (field: keyof typeof errors) =>
    (showErrors ? errors[field] : undefined) ?? serverErrors[`/${field}`];

  const discard = () => {
    setName(mailbox.name);
    setPurpose(mailbox.purpose);
    setOwnAddress(mailbox.ownAddress ?? '');
    setMaxAttachments(String(mailbox.maxAttachments));
    setMaxMb(mbText(mailbox.maxAttachmentBytes));
    setServerErrors({});
    setShowErrors(false);
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (pending) return;
    setServerErrors({});
    if (Object.values(errors).some(Boolean)) {
      setShowErrors(true);
      return;
    }
    setPending(true);
    try {
      const saved = await updateEmailMailbox(mailbox.id, {
        name: name.trim(),
        purpose,
        ...(ownAddress.trim() ? { ownAddress: ownAddress.trim() } : {}),
        maxAttachments: Number(maxAttachments),
        maxAttachmentBytes: Math.round(Number(maxMb.replace(',', '.')) * MIB),
      });
      queryClient.setQueryData(
        EMAIL_MAILBOXES_QUERY_KEY,
        (old: { mailboxes: EmailMailboxDto[] } | undefined) =>
          old ? { ...old, mailboxes: old.mailboxes.map((m) => (m.id === saved.id ? saved : m)) } : old,
      );
      setName(saved.name);
      setOwnAddress(saved.ownAddress ?? '');
      setMaxAttachments(String(saved.maxAttachments));
      setMaxMb(mbText(saved.maxAttachmentBytes));
      toast({ title: 'Cambios guardados.', type: 'success' });
    } catch (e) {
      if (e instanceof EmailMailboxApiError && e.fields.length > 0) {
        setServerErrors(Object.fromEntries(e.fields.map((f) => [f.pointer, f.detail])));
      } else {
        toast({ title: mailboxErrorMessage(e), type: 'error' });
      }
    } finally {
      setPending(false);
    }
  };

  return (
    <SetupSection
      id="email-limits"
      title="Límites y dirección"
      hint="Los límites protegen la lectura de Arconte: lo que supere el máximo se descarta y queda anotado en «Últimos correos»."
    >
      <form onSubmit={submit} noValidate className="space-y-4" aria-label="Límites y dirección de la casilla">
        <div className="grid gap-4 sm:grid-cols-2">
          <SetupField id={`${formId}-name`} label="Nombre" error={err('name')}>
            {(aria) => (
              <input
                {...aria}
                type="text"
                maxLength={80}
                value={name}
                disabled={pending}
                onChange={(e) => setName(e.target.value)}
                className={setupInput}
              />
            )}
          </SetupField>
          <SetupField id={`${formId}-purpose`} label="Destino">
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
        </div>

        <SetupField
          id={`${formId}-own`}
          label="Tu dirección de correo (opcional)"
          hint="La casilla de tu empresa desde la que reenviás. Si la completás, los correos que lleguen a ella también entran acá."
          error={err('ownAddress')}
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

        <div className="grid gap-4 sm:grid-cols-2">
          <SetupField
            id={`${formId}-count`}
            label="Adjuntos por correo"
            hint={`Máximo de la plataforma: ${mailbox.platformMaxAttachments}.`}
            error={err('maxAttachments')}
          >
            {(aria) => (
              <input
                {...aria}
                type="text"
                inputMode="numeric"
                value={maxAttachments}
                disabled={pending}
                onChange={(e) => setMaxAttachments(e.target.value)}
                className={`${setupInput} tabular-nums`}
              />
            )}
          </SetupField>
          <SetupField
            id={`${formId}-size`}
            label="Tamaño por adjunto (MB)"
            hint={`Máximo de la plataforma: ${formatMegabytes(mailbox.platformMaxAttachmentBytes)}.`}
            error={err('maxAttachmentBytes')}
          >
            {(aria) => (
              <input
                {...aria}
                type="text"
                inputMode="decimal"
                value={maxMb}
                disabled={pending}
                onChange={(e) => setMaxMb(e.target.value)}
                className={`${setupInput} tabular-nums`}
              />
            )}
          </SetupField>
        </div>

        <div className="flex flex-wrap items-center gap-2 border-t border-border-subtle pt-4">
          <button type="submit" className={setupBtnPrimary} disabled={pending} aria-busy={pending}>
            {pending ? 'Guardando…' : 'Guardar cambios'}
          </button>
          {dirty ? (
            <button type="button" className={setupBtn} onClick={discard} disabled={pending}>
              Descartar
            </button>
          ) : null}
        </div>
      </form>
      {removeAction ? (
        <div className="border-t border-border-subtle pt-4">
          <p className="mb-2 text-sm text-text-muted">
            Eliminar la casilla borra su lista de correos. Los documentos de
            Arconte se conservan.
          </p>
          {removeAction}
        </div>
      ) : null}
    </SetupSection>
  );
}
