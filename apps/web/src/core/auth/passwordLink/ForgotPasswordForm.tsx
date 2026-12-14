'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import {
  AlertBox,
  FIELD_INPUT_CLASS,
  FIELD_LABEL_CLASS,
  LINK_CLASS,
  PasswordLinkCard,
  SUBMIT_CLASS,
} from './PasswordLinkCard';

/** The same words whether or not the email belongs to a user (S2): no account enumeration. */
export const FORGOT_SENT_MESSAGE =
  'Si el correo está registrado, te enviamos un enlace para restablecer tu contraseña. Revisá tu bandeja (y spam).';
export const FORGOT_WAIT_MESSAGE =
  'Hiciste demasiados pedidos. Esperá unos minutos antes de pedir otro enlace.';
export const FORGOT_FAILED_MESSAGE = 'No pudimos procesar el pedido. Intentá de nuevo en unos minutos.';

/** Public page /olvide-contrasena (user-onboarding S2). */
export function ForgotPasswordForm() {
  const [email, setEmail] = useState('');
  const [loading, setLoading] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const res = await fetch('/api/auth/password/forgot', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: email.trim() }),
      });
      if (res.ok) setSent(true);
      else if (res.status === 429) setError(FORGOT_WAIT_MESSAGE);
      else if (res.status === 400) setError('Ingresá un correo electrónico válido.');
      else setError(FORGOT_FAILED_MESSAGE);
    } catch {
      setError('Error de conexión. Por favor, intentá de nuevo.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <PasswordLinkCard title="Recuperá tu contraseña">
      {sent ? (
        <div className="space-y-6">
          <p role="status" className="text-sm text-text-main">
            {FORGOT_SENT_MESSAGE}
          </p>
          <div className="text-center">
            <Link href="/login" className={LINK_CLASS}>
              Volver a iniciar sesión
            </Link>
          </div>
        </div>
      ) : (
        <>
          <p className="mb-5 text-sm text-text-muted">
            Ingresá tu correo y te enviamos un enlace para elegir una contraseña nueva.
          </p>
          {error ? <AlertBox>{error}</AlertBox> : null}
          <form onSubmit={submit} className="space-y-5">
            <div>
              <label htmlFor="forgot-email" className={FIELD_LABEL_CLASS}>
                Correo electrónico
              </label>
              <input
                id="forgot-email"
                type="email"
                autoComplete="username"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="nombre@empresa.com"
                className={FIELD_INPUT_CLASS}
                required
              />
            </div>
            <button type="submit" disabled={loading} className={SUBMIT_CLASS}>
              {loading ? 'Enviando...' : 'Enviar enlace'}
            </button>
          </form>
          <div className="mt-6 text-center">
            <Link href="/login" className={LINK_CLASS}>
              Volver a iniciar sesión
            </Link>
          </div>
        </>
      )}
    </PasswordLinkCard>
  );
}
