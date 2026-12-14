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
import { useClientBrand } from '../clientBrand';

/** The same words whether or not the email belongs to a user (S2): no account enumeration. */
export const FORGOT_SENT_MESSAGE =
  'Si el correo está registrado, te enviamos un enlace para elegir una contraseña nueva. El enlace vence en 1 hora y sirve una sola vez.';
export const FORGOT_SPAM_MESSAGE =
  '¿No te llegó? Revisá spam o correo no deseado. Puede tardar un par de minutos.';
export const FORGOT_WAIT_MESSAGE =
  'Hiciste demasiados pedidos. Esperá unos minutos antes de pedir otro enlace.';
export const FORGOT_FAILED_MESSAGE = 'No pudimos procesar el pedido. Intentá de nuevo en unos minutos.';

/** Public page /olvide-contrasena (user-onboarding S2, S8). */
export function ForgotPasswordForm() {
  const brand = useClientBrand();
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

  const back = (
    <div className="mt-4 flex justify-center">
      <Link href="/login" className={LINK_CLASS}>
        ← Volver a iniciar sesión
      </Link>
    </div>
  );

  if (sent) {
    return (
      <PasswordLinkCard title="Revisá tu correo" lead={<span role="status">{FORGOT_SENT_MESSAGE}</span>}>
        <p className="mb-6 rounded-lg border border-border-subtle bg-surface p-3 text-sm text-text-muted">
          {FORGOT_SPAM_MESSAGE}
        </p>
        {back}
      </PasswordLinkCard>
    );
  }

  return (
    <PasswordLinkCard
      title="¿Olvidaste tu contraseña?"
      lead={`Escribí el correo con el que entrás${brand ? ` a ${brand.name}` : ''} y te mandamos un enlace para elegir una nueva.`}
    >
      {error ? <AlertBox>{error}</AlertBox> : null}
      <form onSubmit={submit} className="space-y-4">
        <div>
          <label htmlFor="forgot-email" className={FIELD_LABEL_CLASS}>
            Correo electrónico
          </label>
          <input
            id="forgot-email"
            type="email"
            autoComplete="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="nombre@empresa.com"
            className={FIELD_INPUT_CLASS}
            required
          />
        </div>
        <button type="submit" disabled={loading} className={SUBMIT_CLASS}>
          {loading ? 'Enviando...' : 'Enviarme el enlace'}
        </button>
      </form>
      {back}
    </PasswordLinkCard>
  );
}
