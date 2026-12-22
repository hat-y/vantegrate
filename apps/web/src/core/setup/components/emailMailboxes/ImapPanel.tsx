'use client';

import React, { useEffect, useId, useState } from 'react';
import Link from 'next/link';
import { ChevronRight, Info, KeyRound } from 'lucide-react';
import type { EmailMailboxDto } from '@vantegrate/api-types';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import StatusBadge from '@/core/components/ui/StatusBadge';
import {
  EXTERNAL_CREDENTIALS_QUERY_KEY,
  ExternalCredentialsApiError,
  fetchExternalCredentials,
} from '../../externalCredentials/client';
import {
  EMAIL_MAILBOXES_QUERY_KEY,
  EmailMailboxApiError,
  mailboxErrorMessage,
  testEmailImap,
  updateEmailImap,
} from '../../emailMailboxes/client';
import {
  SetupField,
  SetupSection,
  SwitchRow,
  setupBtn,
  setupBtnPrimary,
  setupInput,
} from '../ui';
import { LoadFailure } from '../ui/LoadFailure';
import { EXTERNAL_CREDENTIALS_HREF, formatInstant } from './shared';

const DEFAULT_PORT = '993';
const DEFAULT_FOLDER = 'INBOX';

type Feedback = { kind: 'ok' | 'error'; text: string } | null;

/** «Lectura (IMAP)»: the connection of the client's own mailbox. Only the KEY of a credential is handled here, never a secret. */
export function ImapPanel({
  mailbox,
  onDirtyChange,
}: {
  mailbox: EmailMailboxDto;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const formId = useId();
  const queryClient = useQueryClient();
  const saved = mailbox.imap;
  const savedForm = {
    enabled: saved?.enabled ?? false,
    credential: saved?.credential ?? '',
    host: saved?.host ?? '',
    port: String(saved?.port ?? DEFAULT_PORT),
    folder: saved?.folder ?? DEFAULT_FOLDER,
  };
  const [enabled, setEnabled] = useState(savedForm.enabled);
  const [credential, setCredential] = useState(savedForm.credential);
  const [host, setHost] = useState(savedForm.host);
  const [port, setPort] = useState(savedForm.port);
  const [folder, setFolder] = useState(savedForm.folder);
  const [serverErrors, setServerErrors] = useState<Record<string, string>>({});
  const [showErrors, setShowErrors] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [feedback, setFeedback] = useState<Feedback>(null);

  const credentials = useQuery({
    queryKey: EXTERNAL_CREDENTIALS_QUERY_KEY,
    queryFn: fetchExternalCredentials,
    retry: false,
  });
  // Only a `basic` credential with a user name can open an IMAP session (the backend checks it too).
  const usable = (credentials.data ?? []).filter(
    (c) => c.configured && c.authType === 'basic' && c.username,
  );
  const noCredentials = credentials.isSuccess && usable.length === 0;

  const dirty =
    enabled !== savedForm.enabled ||
    credential !== savedForm.credential ||
    host.trim() !== savedForm.host ||
    port.trim() !== savedForm.port ||
    folder !== savedForm.folder;
  useEffect(() => {
    onDirtyChange(dirty);
  }, [dirty, onDirtyChange]);

  const portNumber = Number(port);
  const errors = {
    '/host': enabled && !host.trim() ? 'El servidor es obligatorio para activar la lectura.' : undefined,
    '/credential': enabled && !credential ? 'Elegí la credencial para activar la lectura.' : undefined,
    '/port':
      port.trim() === '' || !Number.isInteger(portNumber) || portNumber < 1 || portNumber > 65535
        ? 'Tiene que ser un número entre 1 y 65535.'
        : undefined,
    '/folder': folder.trim() ? undefined : 'La carpeta es obligatoria.',
  };
  const err = (pointer: keyof typeof errors | '/enabled') =>
    (showErrors ? errors[pointer as keyof typeof errors] : undefined) ?? serverErrors[pointer];

  const discard = () => {
    setEnabled(savedForm.enabled);
    setCredential(savedForm.credential);
    setHost(savedForm.host);
    setPort(savedForm.port);
    setFolder(savedForm.folder);
    setServerErrors({});
    setShowErrors(false);
    setFeedback(null);
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (saving || testing) return;
    setServerErrors({});
    setFeedback(null);
    if (Object.values(errors).some(Boolean)) {
      setShowErrors(true);
      return;
    }
    setSaving(true);
    try {
      const next = await updateEmailImap(mailbox.id, {
        enabled,
        ...(host.trim() ? { host: host.trim() } : {}),
        port: portNumber,
        folder,
        ...(credential ? { credential } : {}),
      });
      queryClient.setQueryData(
        EMAIL_MAILBOXES_QUERY_KEY,
        (old: { mailboxes: EmailMailboxDto[] } | undefined) =>
          old ? { ...old, mailboxes: old.mailboxes.map((m) => (m.id === next.id ? next : m)) } : old,
      );
      const s = next.imap;
      setEnabled(s?.enabled ?? enabled);
      setCredential(s?.credential ?? '');
      setHost(s?.host ?? '');
      setPort(String(s?.port ?? DEFAULT_PORT));
      setFolder(s?.folder ?? DEFAULT_FOLDER);
      setFeedback({ kind: 'ok', text: 'Cambios guardados.' });
    } catch (e) {
      if (e instanceof EmailMailboxApiError && e.fields.length > 0) {
        setServerErrors(Object.fromEntries(e.fields.map((f) => [f.pointer, f.detail])));
        setFeedback({ kind: 'error', text: 'Revisá los campos marcados.' });
      } else {
        setFeedback({ kind: 'error', text: mailboxErrorMessage(e) });
      }
    } finally {
      setSaving(false);
    }
  };

  const test = async () => {
    if (saving || testing) return;
    setFeedback(null);
    setTesting(true);
    try {
      await testEmailImap(mailbox.id);
      setFeedback({ kind: 'ok', text: 'Conexión correcta: se pudo iniciar sesión y abrir la carpeta.' });
    } catch (e) {
      const generic = mailboxErrorMessage(e);
      const detail =
        e instanceof EmailMailboxApiError && e.code === 'EMAIL_IMAP_TEST_FAILED' ? e.detail : undefined;
      setFeedback({
        kind: 'error',
        text: detail
          ? `No se pudo conectar. ${detail}`
          : e instanceof EmailMailboxApiError && e.code === 'EMAIL_IMAP_TEST_FAILED'
            ? 'No se pudo conectar. Revisá el servidor, el puerto y la credencial.'
            : generic,
      });
    } finally {
      setTesting(false);
    }
  };

  const locked = saving || testing || noCredentials;
  const canTest = Boolean(saved?.host && saved.credential) && !dirty && !locked;
  const state = !saved?.enabled
    ? { label: saved?.host ? 'Desactivada' : 'Sin configurar', status: 'neutral' as const }
    : saved.lastError
      ? { label: 'Con error', status: 'danger' as const }
      : { label: 'Activa', status: 'success' as const };

  return (
    <SetupSection
      id="email-imap"
      title="Lectura directa (IMAP)"
      hint="Vantegrate lee la casilla de tu empresa y manda los adjuntos a Arconte, sin que tengas que configurar un reenvío."
    >
      {credentials.isPending ? (
        <p className="text-sm text-text-muted">Cargando credenciales…</p>
      ) : null}
      {credentials.isError ? (
        credentials.error instanceof ExternalCredentialsApiError && credentials.error.status === 403 ? (
          <p role="alert" className="text-sm text-status-danger">
            No tenés acceso a Credenciales externas. Pedile a quien administre tu organización que cargue la
            credencial.
          </p>
        ) : (
          <LoadFailure
            message="No se pudieron cargar las credenciales."
            onRetry={() => void credentials.refetch()}
          />
        )
      ) : null}

      <form
        id={formId}
        onSubmit={submit}
        noValidate
        aria-label="Lectura directa (IMAP)"
        className="@container space-y-4"
      >
        <dl className="grid gap-3 rounded-lg border border-border-subtle bg-surface-workspace p-3 text-sm @min-[640px]:grid-cols-3">
          <div>
            <dt className="text-text-muted">Estado</dt>
            <dd className="mt-1">
              <StatusBadge status={state.status}>{state.label}</StatusBadge>
            </dd>
          </div>
          <div>
            <dt className="text-text-muted">Última revisión</dt>
            <dd className="mt-1 text-text-main">
              {saved?.lastPolledAt
                ? formatInstant(saved.lastPolledAt)
                : "Todavía no se revisó"}
            </dd>
          </div>
          <div>
            <dt className="text-text-muted">Último error</dt>
            <dd className="mt-1 break-words text-text-main">
              {saved?.lastError ?? "Sin errores"}
            </dd>
          </div>
        </dl>

        <div className="flex items-start gap-2 rounded-lg border border-status-info/25 bg-status-info-soft p-3 text-sm text-text-main">
          <Info
            className="mt-0.5 size-4 shrink-0 text-status-info"
            aria-hidden="true"
          />
          <p>
            Solo se leen los correos que lleguen <b>después de conectar</b>. Tu
            casilla no se modifica: no se marca, mueve ni borra nada.
          </p>
        </div>
        <SwitchRow
          id={`${formId}-enabled`}
          label="Leer esta casilla por IMAP"
          hint="Revisamos la casilla cada 2 minutos."
          checked={enabled}
          onChange={setEnabled}
          disabled={locked}
        />
        {err("/enabled") ? (
          <p role="alert" className="text-sm font-medium text-status-danger">
            {err("/enabled")}
          </p>
        ) : null}

        {noCredentials ? (
          <div className="flex flex-col items-center gap-1 rounded-lg border border-dashed border-border-strong bg-background px-4 py-6 text-center">
            <KeyRound
              className="mb-1 size-6 text-text-muted"
              aria-hidden="true"
            />
            <h3 className="text-base font-semibold text-text-main">
              Primero creá una credencial
            </h3>
            <p className="max-w-[52ch] text-sm text-text-muted">
              La lectura directa necesita el usuario y la contraseña de
              aplicación de esta casilla. Se cargan una sola vez en Setup →
              Credenciales externas, quedan cifradas y no se vuelven a mostrar.
              Después volvés acá y elegís cuál usar.
            </p>
            <Link
              href={EXTERNAL_CREDENTIALS_HREF}
              className={`${setupBtnPrimary} mt-2`}
            >
              Ir a Credenciales externas
              <ChevronRight className="size-4" aria-hidden="true" />
            </Link>
          </div>
        ) : null}

        <fieldset disabled={locked} className="min-w-0 space-y-4 border-0 p-0">
          <div className="grid gap-4 @min-[480px]:grid-cols-[minmax(0,1fr)_6rem_minmax(0,1fr)] @min-[900px]:grid-cols-[minmax(0,1.4fr)_minmax(0,1.2fr)_6rem_minmax(0,1fr)]">
            <div className="@min-[480px]:col-span-3 @min-[900px]:col-span-1">
              <SetupField
                id={`${formId}-credential`}
                label="Credencial"
                hint="Se elige de Credenciales externas. Acá nunca se ve ni se escribe la contraseña."
                error={err("/credential")}
              >
                {(aria) => (
                  <select
                    {...aria}
                    value={credential}
                    disabled={locked || credentials.isPending}
                    onChange={(e) => setCredential(e.target.value)}
                    className={setupInput}
                  >
                    <option value="">Elegí una credencial</option>
                    {credential &&
                    !usable.some((c) => c.provider === credential) ? (
                      <option value={credential}>{credential}</option>
                    ) : null}
                    {usable.map((c) => (
                      <option key={c.provider} value={c.provider}>
                        {c.label} ({c.username})
                      </option>
                    ))}
                  </select>
                )}
              </SetupField>
            </div>
            <SetupField
              id={`${formId}-host`}
              label="Servidor"
              hint="Solo el nombre, por ejemplo imap.gmail.com."
              error={err('/host')}
            >
              {(aria) => (
                <input
                  {...aria}
                  type="text"
                  autoComplete="off"
                  spellCheck={false}
                  value={host}
                  placeholder="imap.gmail.com"
                  onChange={(e) => setHost(e.target.value)}
                  className={setupInput}
                />
              )}
            </SetupField>
            <SetupField id={`${formId}-port`} label="Puerto" error={err('/port')}>
              {(aria) => (
                <input
                  {...aria}
                  type="text"
                  inputMode="numeric"
                  value={port}
                  onChange={(e) => setPort(e.target.value)}
                  className={`${setupInput} tabular-nums`}
                />
              )}
            </SetupField>
            <SetupField
              id={`${formId}-folder`}
              label="Carpeta"
              error={err("/folder")}
            >
              {(aria) => (
                <input
                  {...aria}
                  type="text"
                  autoComplete="off"
                  spellCheck={false}
                  maxLength={255}
                  value={folder}
                  onChange={(e) => setFolder(e.target.value)}
                  className={setupInput}
                />
              )}
            </SetupField>
          </div>
        </fieldset>

        <p className="text-sm text-text-muted">
          En Gmail usá una contraseña de aplicación y cargala sin espacios (16 letras seguidas).
        </p>
        {!mailbox.ownAddress ? (
          <p className="text-sm text-text-muted">
            Para activar la lectura cargá antes tu dirección de correo en «Límites y dirección».
          </p>
        ) : null}

        <div className="sticky bottom-0 z-10 -mx-5 -mb-5 space-y-2 rounded-b-xl border-t border-border-subtle bg-surface px-5 py-3 [@media(min-height:900px)]:static [@media(min-height:900px)]:mx-0 [@media(min-height:900px)]:mb-0 [@media(min-height:900px)]:bg-transparent [@media(min-height:900px)]:px-0">
          <div aria-live="polite" className="min-h-0">
            {feedback ? (
              <p
                role={feedback.kind === 'error' ? 'alert' : 'status'}
                className={`text-sm font-medium ${feedback.kind === 'error' ? 'text-status-danger' : 'text-status-success'}`}
              >
                {feedback.text}
              </p>
            ) : null}
          </div>
          {dirty && saved?.host ? (
            <p className="text-sm text-text-muted">Guardá los cambios para poder probar la conexión.</p>
          ) : null}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="submit"
              className={setupBtnPrimary}
              disabled={locked || !dirty}
              aria-busy={saving}
            >
              {saving ? 'Guardando…' : 'Guardar cambios'}
            </button>
            <button
              type="button"
              className={setupBtn}
              onClick={() => void test()}
              disabled={!canTest}
              aria-busy={testing}
            >
              {testing ? 'Probando…' : 'Probar conexión'}
            </button>
            {dirty ? (
              <button type="button" className={setupBtn} onClick={discard} disabled={locked}>
                Descartar
              </button>
            ) : null}
          </div>
        </div>
      </form>
    </SetupSection>
  );
}
