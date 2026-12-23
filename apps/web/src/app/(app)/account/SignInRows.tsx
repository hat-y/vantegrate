'use client';

import React, { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { ChangeEmailResponse } from '@vantegrate/api-types';
import {
  EMAIL_CHANGE_KEY,
  cancelEmailChange,
  fetchEmailChange,
  resendEmailChange,
} from '@/core/account/client';
import { untilWords } from '@/core/account/when';
import { useToast } from '@/core/components/ui/Toast';
import { userMessage } from '@/core/lib/errors/userError';
import type { SetupApiError } from '@/core/setup/permissions/types';
import { setupBtn } from '@/core/setup/components/ui';
import { Breakable } from './Breakable';
import { EmailWindow, emailChangeMessage } from './EmailWindow';
import { ChangePasswordForm } from './password/ChangePasswordForm';

function Row({
  title,
  note,
  tone = '',
  children,
}: {
  title: React.ReactNode;
  note: React.ReactNode;
  tone?: string;
  children?: React.ReactNode;
}) {
  return (
    <div className={`flex flex-wrap items-center justify-between gap-3 px-4 py-4 sm:px-5 ${tone}`}>
      <div className="min-w-0 flex-[1_1_auto] [overflow-wrap:anywhere]">
        <p className="text-base text-text-main">{title}</p>
        <p className="max-w-[56ch] text-sm text-text-muted">{note}</p>
      </div>
      {children ? <div className="flex flex-wrap gap-2 max-sm:w-full max-sm:[&>button]:flex-1">{children}</div> : null}
    </div>
  );
}

/** «Cómo entrás»: the email, a change of it waiting to be confirmed, and the password. */
export function SignInRows({
  email,
  pending: initial,
  actingAsName,
}: {
  email: string;
  /** The change waiting when the page was read; `undefined` when that could not be asked. */
  pending: ChangeEmailResponse | null | undefined;
  actingAsName: string | null;
}) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [asking, setAsking] = useState<'email' | 'password' | null>(null);
  const [busy, setBusy] = useState<'resend' | 'cancel' | null>(null);
  const pending = useQuery({
    queryKey: EMAIL_CHANGE_KEY,
    queryFn: ({ signal }) => fetchEmailChange(signal),
    initialData: initial,
    enabled: !actingAsName,
  }).data;

  /** What the change just made is what is shown: no answer asked before it may replace it. */
  const show = async (value: ChangeEmailResponse | null) => {
    await queryClient.cancelQueries({ queryKey: EMAIL_CHANGE_KEY });
    queryClient.setQueryData(EMAIL_CHANGE_KEY, value);
  };

  const resend = async () => {
    setBusy('resend');
    try {
      const sent = await resendEmailChange();
      await show(sent);
      toast({ title: `Le mandamos otro enlace a ${sent.newEmail}`, type: 'success' });
    } catch (err) {
      toast({ title: emailChangeMessage(err), type: 'error' });
      if ((err as SetupApiError).status === 404) void queryClient.invalidateQueries({ queryKey: EMAIL_CHANGE_KEY });
    } finally {
      setBusy(null);
    }
  };

  const cancel = async () => {
    setBusy('cancel');
    try {
      await cancelEmailChange();
      await show(null);
      toast({ title: 'Cancelamos el cambio de correo.', type: 'success' });
    } catch (err) {
      toast({ title: userMessage(err, 'No pudimos cancelar el cambio. Probá de nuevo.'), type: 'error' });
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="-m-4 divide-y divide-border-subtle sm:-m-5">
      <Row title={<Breakable text={email} />} note="Correo">
        {actingAsName || pending ? null : (
          <button type="button" className={setupBtn} onClick={() => setAsking('email')}>
            Cambiar correo
          </button>
        )}
      </Row>
      {pending && !actingAsName ? (
        <Row
          title={<Breakable text={pending.newEmail} />}
          note={`Falta confirmarlo. El enlace vence ${untilWords(pending.expiresAt)}.`}
          tone="bg-status-warning-soft"
        >
          <button type="button" className={setupBtn} disabled={!!busy} onClick={() => void resend()}>
            {busy === 'resend' ? 'Enviando…' : 'Enviar de nuevo'}
          </button>
          <button type="button" className={`${setupBtn} !text-status-danger`} disabled={!!busy} onClick={() => void cancel()}>
            Cancelar cambio
          </button>
        </Row>
      ) : null}
      <Row title={<span aria-hidden="true">••••••••••</span>} note="Contraseña">
        {actingAsName ? null : (
          <button type="button" className={setupBtn} onClick={() => setAsking('password')}>
            Cambiar contraseña
          </button>
        )}
      </Row>
      {actingAsName ? (
        <p className="px-4 py-4 text-sm text-text-muted sm:px-5">
          Estás viendo como {actingAsName}: el correo y la contraseña solo los cambia {actingAsName}.
        </p>
      ) : null}
      {asking === 'email' ? (
        <EmailWindow
          email={email}
          onClose={() => setAsking(null)}
          onRequested={async (change) => {
            await show(change);
            setAsking(null);
            toast({ title: `Le mandamos el enlace a ${change.newEmail}`, type: 'success' });
          }}
        />
      ) : null}
      {asking === 'password' ? <ChangePasswordForm forced={false} email={email} onClose={() => setAsking(null)} /> : null}
    </div>
  );
}
