'use client';

import { userMessage } from '@/core/lib/errors/userError';
import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import type { PasswordLinkPurpose, PasswordTokenInfo } from '@vantegrate/api-types';
import { useClientBrand } from '../clientBrand';
import { estimatePasswordStrength, isPasswordAcceptable } from '../passwordStrength';
import {
  AlertBox,
  LINK_CLASS,
  PasswordLinkCard,
  SUBMIT_CLASS,
} from './PasswordLinkCard';
import { PasswordField } from './PasswordField';
import { PasswordStrengthMeter } from './PasswordStrengthMeter';

export const RESET_MESSAGES = {
  invalid: 'El enlace no es válido o ya se usó.',
  expired: 'El enlace venció.',
  linkLifetimes:
    'Los enlaces de invitación duran 48 horas y los de recuperación 1 hora, y se usan una sola vez.',
  loadFailed: 'No pudimos comprobar el enlace. Intentá de nuevo en unos minutos.',
  mismatch: 'Las contraseñas no coinciden.',
  connection: 'Error de conexión. Por favor, intentá de nuevo.',
} as const;

type View =
  | { kind: 'loading' }
  | { kind: 'dead'; reason: 'invalid' | 'expired' }
  | { kind: 'error' }
  | { kind: 'ready'; purpose: PasswordLinkPurpose; displayName: string; emailMasked: string };

const NEW_LINK_CLASS = `${SUBMIT_CLASS} no-underline`;

/**
 * Public page /restablecer-contrasena?token=… (user-onboarding S1, S2, S4, S6, S8): one page for
 * the invitation (create the first password) and the recovery (choose a new one). The token is
 * read once from the address and removed from the history right away, so it neither stays in the
 * address bar nor travels in a Referer (the page also sends `no-referrer`). The save button needs
 * the same rule as the backend: 8 characters, level «Media», and both fields equal.
 */
export function ResetPasswordForm() {
  const router = useRouter();
  const ids = useId();
  const brand = useClientBrand();
  const tokenRef = useRef<string | null>(null);
  const [view, setView] = useState<View>({ kind: 'loading' });
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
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
          setView({
            kind: 'ready',
            purpose: info.purpose,
            displayName: info.displayName,
            emailMasked: info.emailMasked,
          });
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

  const strength = useMemo(
    () => estimatePasswordStrength(password, { tenant: brand?.slug }),
    [password, brand?.slug],
  );
  const mismatch = confirm.length > 0 && confirm !== password;
  const canSave = isPasswordAcceptable(strength) && confirm === password && !saving;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSave) return;
    setError(null);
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
        setError(userMessage(body.error, 'No se pudo guardar la contraseña. Intentá de nuevo.'));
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
        <p role="status" className="text-sm text-text-muted">
          Comprobando el enlace…
        </p>
      </PasswordLinkCard>
    );
  }

  if (view.kind === 'dead' || view.kind === 'error') {
    const dead = view.kind === 'dead';
    return (
      <PasswordLinkCard
        title={dead ? 'Este enlace ya no sirve' : 'No pudimos comprobar el enlace'}
        lead={dead ? RESET_MESSAGES.linkLifetimes : undefined}
      >
        <p role="alert" className="mb-6 text-sm text-text-main">
          {dead
            ? view.reason === 'expired'
              ? RESET_MESSAGES.expired
              : RESET_MESSAGES.invalid
            : RESET_MESSAGES.loadFailed}{' '}
          Pedí uno nuevo para elegir tu contraseña.
        </p>
        <Link href="/olvide-contrasena" className={NEW_LINK_CLASS}>
          Pedir un enlace nuevo
        </Link>
        <div className="mt-4 flex justify-center">
          <Link href="/login" className={LINK_CLASS}>
            ← Volver a iniciar sesión
          </Link>
        </div>
      </PasswordLinkCard>
    );
  }

  const invite = String(view.purpose) === 'invite';
  const client = brand?.name;
  const hintId = `${ids}-hint`;
  const matchId = `${ids}-match`;
  const lead = invite
    ? `Te damos la bienvenida${client ? ` a ${client}` : ''}. Elegí la contraseña con la que vas a entrar desde ahora.`
    : `Elegí la contraseña con la que vas a entrar${client ? ` a ${client}` : ''} desde ahora. Cerramos tus otras sesiones abiertas.`;
  return (
    <PasswordLinkCard title={invite ? 'Creá tu contraseña' : 'Elegí una contraseña nueva'} lead={lead}>
      <div className="mb-5 flex items-center gap-3 rounded-xl border border-border-subtle bg-surface p-3">
        <div
          aria-hidden="true"
          className="grid size-10 flex-none place-items-center rounded-full bg-primary-soft font-bold text-primary"
        >
          {(view.displayName || view.emailMasked).charAt(0).toUpperCase()}
        </div>
        <div className="min-w-0">
          <b className="block break-all text-sm leading-snug">{view.emailMasked}</b>
          <span className="text-[13px] text-text-muted">
            {view.displayName}
            {brand ? (
              <>
                {' · Cuenta de '}
                <strong>{brand.name}</strong>
                {` · ${brand.host}`}
              </>
            ) : null}
          </span>
        </div>
      </div>
      {error ? <AlertBox>{error}</AlertBox> : null}
      <form onSubmit={submit} noValidate>
        <PasswordField
          id={`${ids}-password`}
          label={invite ? 'Contraseña' : 'Contraseña nueva'}
          value={password}
          onChange={setPassword}
          autoComplete="new-password"
          describedBy={hintId}
        />
        <PasswordStrengthMeter strength={strength} clientName={client} hintId={hintId} />
        <div className="mt-5">
          <PasswordField
            id={`${ids}-confirm`}
            label="Repetí la contraseña"
            value={confirm}
            onChange={setConfirm}
            autoComplete="new-password"
            describedBy={mismatch ? matchId : undefined}
            invalid={mismatch}
          />
          {mismatch ? (
            <p id={matchId} role="alert" className="mt-1 text-[13px] font-medium text-status-danger">
              {RESET_MESSAGES.mismatch}
            </p>
          ) : null}
        </div>
        <button type="submit" disabled={!canSave} className={`${SUBMIT_CLASS} mt-5`}>
          {saving ? 'Guardando...' : 'Guardar contraseña'}
        </button>
        {!canSave && !saving ? (
          <p className="mt-2 text-center text-[13px] text-text-muted">
            Se habilita cuando la fortaleza llega a Media y las dos contraseñas coinciden.
          </p>
        ) : null}
      </form>
    </PasswordLinkCard>
  );
}
