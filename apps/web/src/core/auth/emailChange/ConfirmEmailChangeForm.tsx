'use client';

import React, { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import type { EmailChangeTokenInfo } from '@vantegrate/api-types';
import { AlertBox, LINK_CLASS, PasswordLinkCard, SUBMIT_CLASS } from '../passwordLink/PasswordLinkCard';

export const EMAIL_CHANGE_MESSAGES = {
  invalid: 'El enlace no es válido o ya se usó.',
  expired: 'El enlace venció.',
  inUse: 'Ese correo ya lo usa otra persona de la organización. Pedile a tu administración que use otro.',
  loadFailed: 'No pudimos comprobar el enlace. Intentá de nuevo en unos minutos.',
  connection: 'Error de conexión. Por favor, intentá de nuevo.',
  generic: 'No pudimos confirmar el correo. Intentá de nuevo.',
} as const;

type View =
  | { kind: 'loading' }
  | { kind: 'dead'; reason: 'invalid' | 'expired' | 'inUse' }
  | { kind: 'error' }
  | { kind: 'ready'; displayName: string; newEmail: string }
  | { kind: 'done'; newEmail: string };

/**
 * Public page for the link that confirms a new email (user-admin S2). Like the password links,
 * the token is read once from the address and removed from the history; nothing is spent until
 * the person presses the button (opening the link, or a mail scanner doing it, changes nothing).
 * Confirming closes every session, so the next step is to log in with the new address.
 */
export function ConfirmEmailChangeForm() {
  const tokenRef = useRef<string | null>(null);
  const [view, setView] = useState<View>({ kind: 'loading' });
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (tokenRef.current === null) {
      const url = new URL(window.location.href);
      tokenRef.current = url.searchParams.get('token') ?? '';
      if (url.searchParams.has('token')) {
        window.history.replaceState(window.history.state, '', url.pathname);
      }
    }
    const token = tokenRef.current;
    if (!token) {
      setView({ kind: 'dead', reason: 'invalid' });
      return;
    }
    const controller = new AbortController();
    (async () => {
      try {
        const res = await fetch(`/api/auth/email-change/token/${encodeURIComponent(token)}`, {
          cache: 'no-store',
          referrerPolicy: 'no-referrer',
          signal: controller.signal,
        });
        if (res.ok) {
          const info = (await res.json()) as EmailChangeTokenInfo;
          setView({ kind: 'ready', displayName: info.displayName, newEmail: info.newEmail });
          return;
        }
        const body = (await res.json().catch(() => ({}))) as { code?: string };
        if (res.status === 410 && body.code === 'LINK_EXPIRED') {
          setView({ kind: 'dead', reason: 'expired' });
        } else if (res.status >= 400 && res.status < 500 && res.status !== 429) {
          setView({ kind: 'dead', reason: 'invalid' });
        } else {
          setView({ kind: 'error' });
        }
      } catch (err) {
        if ((err as { name?: string })?.name !== 'AbortError') setView({ kind: 'error' });
      }
    })();
    return () => controller.abort();
  }, []);

  const confirm = async () => {
    if (view.kind !== 'ready' || saving) return;
    const { newEmail } = view;
    setError(null);
    setSaving(true);
    try {
      const res = await fetch('/api/auth/email-change/confirm', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        referrerPolicy: 'no-referrer',
        body: JSON.stringify({ token: tokenRef.current }),
      });
      if (res.ok) {
        setView({ kind: 'done', newEmail });
        return;
      }
      const body = (await res.json().catch(() => ({}))) as { code?: string };
      if (res.status === 410) {
        setView({ kind: 'dead', reason: body.code === 'LINK_EXPIRED' ? 'expired' : 'invalid' });
      } else if (res.status === 409 && body.code === 'EMAIL_IN_USE') {
        setView({ kind: 'dead', reason: 'inUse' });
      } else {
        setError(EMAIL_CHANGE_MESSAGES.generic);
      }
    } catch {
      setError(EMAIL_CHANGE_MESSAGES.connection);
    } finally {
      setSaving(false);
    }
  };

  if (view.kind === 'loading') {
    return (
      <PasswordLinkCard title="Un momento…">
        <p role="status" className="text-sm text-text-muted">
          Comprobando el enlace…
        </p>
      </PasswordLinkCard>
    );
  }

  if (view.kind === 'dead' || view.kind === 'error') {
    const message =
      view.kind === 'error'
        ? EMAIL_CHANGE_MESSAGES.loadFailed
        : EMAIL_CHANGE_MESSAGES[view.reason];
    const retryable = view.kind === 'error';
    return (
      <PasswordLinkCard title={retryable ? 'No pudimos comprobar el enlace' : 'Este enlace ya no sirve'}>
        <p role="alert" className="mb-6 text-sm text-text-main">
          {message}
          {view.kind === 'dead' && view.reason !== 'inUse'
            ? ' Pedile a tu administración que te envíe uno nuevo.'
            : ''}
        </p>
        <div className="flex justify-center">
          <Link href="/login" className={LINK_CLASS}>
            ← Volver a iniciar sesión
          </Link>
        </div>
      </PasswordLinkCard>
    );
  }

  if (view.kind === 'done') {
    return (
      <PasswordLinkCard
        title="Listo, confirmamos tu correo"
        lead="Cerramos tus sesiones abiertas. Desde ahora entrás con tu correo nuevo y la misma contraseña."
      >
        <p role="status" className="mb-6 break-all text-sm font-semibold text-text-main">
          {view.newEmail}
        </p>
        <Link href="/login" className={`${SUBMIT_CLASS} no-underline`}>
          Iniciar sesión
        </Link>
      </PasswordLinkCard>
    );
  }

  return (
    <PasswordLinkCard
      title="Confirmá tu nuevo correo"
      lead="Tu administración pidió usar este correo para tu cuenta. Hasta que lo confirmes, seguís entrando con el correo de siempre."
    >
      <div className="mb-5 rounded-xl border border-border-subtle bg-surface p-3">
        <b className="block break-all text-sm leading-snug">{view.newEmail}</b>
        <span className="text-[13px] text-text-muted">{view.displayName}</span>
      </div>
      {error ? <AlertBox>{error}</AlertBox> : null}
      <button type="button" onClick={confirm} disabled={saving} className={SUBMIT_CLASS}>
        {saving ? 'Confirmando...' : 'Confirmar mi nuevo correo'}
      </button>
      <p className="mt-3 text-center text-[13px] text-text-muted">
        Al confirmar, cerramos tus sesiones abiertas y entrás con este correo.
      </p>
    </PasswordLinkCard>
  );
}
