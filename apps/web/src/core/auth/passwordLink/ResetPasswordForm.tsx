'use client';

import React, { useEffect, useId, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Eye, EyeOff } from 'lucide-react';
import type { PasswordLinkPurpose, PasswordTokenInfo } from '@vantegrate/api-types';
import { MIN_NEW_PASSWORD_CHARS } from '@/app/(app)/account/password/ChangePasswordForm';
import {
  AlertBox,
  FIELD_INPUT_CLASS,
  FIELD_LABEL_CLASS,
  LINK_CLASS,
  PasswordLinkCard,
  SUBMIT_CLASS,
} from './PasswordLinkCard';

export const RESET_MESSAGES = {
  invalid: 'El enlace no es válido o ya se usó.',
  expired: 'El enlace venció.',
  loadFailed: 'No pudimos comprobar el enlace. Intentá de nuevo en unos minutos.',
  mismatch: 'La confirmación no coincide con la contraseña.',
  connection: 'Error de conexión. Por favor, intentá de nuevo.',
} as const;

type View =
  | { kind: 'loading' }
  | { kind: 'dead'; reason: 'invalid' | 'expired' }
  | { kind: 'error' }
  | { kind: 'ready'; purpose: PasswordLinkPurpose; displayName: string };

function PasswordField({
  id,
  label,
  value,
  onChange,
  visible,
  describedBy,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
  visible: boolean;
  describedBy?: string;
}) {
  return (
    <div>
      <label htmlFor={id} className={FIELD_LABEL_CLASS}>
        {label}
      </label>
      <input
        id={id}
        type={visible ? 'text' : 'password'}
        autoComplete="new-password"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-describedby={describedBy}
        className={FIELD_INPUT_CLASS}
        required
      />
    </div>
  );
}

/**
 * Public page /restablecer-contrasena?token=… (user-onboarding S1, S2, S4): one page for the
 * invitation (create the first password) and the recovery (choose a new one). The token is read
 * once from the address and removed from the history right away, so it neither stays in the
 * address bar nor travels in a Referer (the page also sends `no-referrer`).
 */
export function ResetPasswordForm() {
  const router = useRouter();
  const ids = useId();
  const tokenRef = useRef<string | null>(null);
  const [view, setView] = useState<View>({ kind: 'loading' });
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [visible, setVisible] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    // Strict mode runs effects twice: the second run no longer finds the token in the address.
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
        const res = await fetch(`/api/auth/password/token/${encodeURIComponent(token)}`, {
          cache: 'no-store',
          referrerPolicy: 'no-referrer',
          signal: controller.signal,
        });
        if (res.ok) {
          const info = (await res.json()) as PasswordTokenInfo;
          setView({ kind: 'ready', purpose: info.purpose, displayName: info.displayName });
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

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if ([...password].length < MIN_NEW_PASSWORD_CHARS) {
      setError(`La contraseña debe tener al menos ${MIN_NEW_PASSWORD_CHARS} caracteres.`);
      return;
    }
    if (password !== confirm) {
      setError(RESET_MESSAGES.mismatch);
      return;
    }
    setSaving(true);
    try {
      const res = await fetch('/api/auth/password/reset', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        referrerPolicy: 'no-referrer',
        body: JSON.stringify({ token: tokenRef.current, newPassword: password }),
      });
      if (res.ok) {
        router.replace('/login?reset=ok');
        return;
      }
      const body = (await res.json().catch(() => ({}))) as { code?: string; error?: string };
      if (res.status === 410) {
        setView({
          kind: 'dead',
          reason: body.code === 'LINK_EXPIRED' ? 'expired' : 'invalid',
        });
      } else {
        setError(body.error || 'No se pudo guardar la contraseña. Intentá de nuevo.');
      }
    } catch {
      setError(RESET_MESSAGES.connection);
    } finally {
      setSaving(false);
    }
  };

  if (view.kind === 'loading') {
    return (
      <PasswordLinkCard title="Un momento…">
        <p role="status" className="text-sm text-text-muted text-center">
          Comprobando el enlace…
        </p>
      </PasswordLinkCard>
    );
  }

  if (view.kind === 'dead') {
    return (
      <PasswordLinkCard title="No podemos usar este enlace">
        <p role="alert" className="mb-6 text-sm text-text-main">
          {view.reason === 'expired' ? RESET_MESSAGES.expired : RESET_MESSAGES.invalid} Pedí uno
          nuevo para elegir tu contraseña.
        </p>
        <div className="text-center">
          <Link href="/olvide-contrasena" className={LINK_CLASS}>
            Pedir un enlace nuevo
          </Link>
        </div>
      </PasswordLinkCard>
    );
  }

  if (view.kind === 'error') {
    return (
      <PasswordLinkCard title="No pudimos comprobar el enlace">
        <p role="alert" className="mb-6 text-sm text-text-main">
          {RESET_MESSAGES.loadFailed}
        </p>
        <div className="text-center">
          <Link href="/olvide-contrasena" className={LINK_CLASS}>
            Pedir un enlace nuevo
          </Link>
        </div>
      </PasswordLinkCard>
    );
  }

  const invite = String(view.purpose) === 'invite';
  const helpId = `${ids}-help`;
  return (
    <PasswordLinkCard title={invite ? 'Creá tu contraseña' : 'Elegí una contraseña nueva'}>
      <p className="mb-5 text-sm text-text-muted">
        {invite
          ? `Hola, ${view.displayName}. Con esta contraseña vas a iniciar sesión con tu correo.`
          : `Hola, ${view.displayName}. Al guardarla se cierran tus otras sesiones abiertas.`}
      </p>
      {error ? <AlertBox>{error}</AlertBox> : null}
      <form onSubmit={submit} className="space-y-5">
        <PasswordField
          id={`${ids}-password`}
          label="Contraseña"
          value={password}
          onChange={setPassword}
          visible={visible}
          describedBy={helpId}
        />
        <p id={helpId} className="-mt-3 text-xs text-text-muted">
          Al menos {MIN_NEW_PASSWORD_CHARS} caracteres y distinta de tu correo.
        </p>
        <PasswordField
          id={`${ids}-confirm`}
          label="Repetir contraseña"
          value={confirm}
          onChange={setConfirm}
          visible={visible}
        />
        <button
          type="button"
          onClick={() => setVisible((v) => !v)}
          aria-pressed={visible}
          className="inline-flex items-center gap-2 text-xs font-semibold text-text-muted hover:text-text-main focus:outline-none focus-visible:ring-2 focus-visible:ring-primary rounded"
        >
          {visible ? <EyeOff className="size-4" aria-hidden="true" /> : <Eye className="size-4" aria-hidden="true" />}
          {visible ? 'Ocultar contraseñas' : 'Mostrar contraseñas'}
        </button>
        <button type="submit" disabled={saving} className={SUBMIT_CLASS}>
          {saving ? 'Guardando...' : invite ? 'Crear contraseña' : 'Guardar contraseña'}
        </button>
      </form>
    </PasswordLinkCard>
  );
}
