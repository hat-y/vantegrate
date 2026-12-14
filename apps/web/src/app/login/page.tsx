'use client';

import React, { useState, useSyncExternalStore } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useClientBrand } from '@/core/auth/clientBrand';
import {
  Banner,
  FIELD_INPUT_CLASS,
  FIELD_LABEL_CLASS,
  LINK_CLASS,
  PasswordLinkCard,
  SUBMIT_CLASS,
} from '@/core/auth/passwordLink/PasswordLinkCard';
import { PasswordField } from '@/core/auth/passwordLink/PasswordField';

const subscribeNever = () => () => {};

export default function LoginPage() {
  const router = useRouter();
  const brand = useClientBrand();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<{ message: string; limited: boolean } | null>(null);
  // After spending a password link the reset page sends people here with `?reset=ok`.
  const passwordSet = useSyncExternalStore(
    subscribeNever,
    () => new URLSearchParams(window.location.search).get('reset') === 'ok',
    () => false,
  );

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError(null);

    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
      });

      const data = (await res.json().catch(() => ({}))) as { error?: string };

      if (!res.ok) {
        // The BFF answers every failure (wrong password, login limit, ...)
        // with a Spanish `{error}`; show it as is.
        setError({
          message: data.error || 'No se pudo iniciar sesión. Intentá de nuevo.',
          limited: res.status === 429,
        });
        return;
      }

      // Stage 7B-1: the back sets `vantegrate_session` as an httpOnly
      // cookie via Set-Cookie on this response. The browser no longer
      // needs to (and must not) write the token via document.cookie.

      router.push('/inicio');
      router.refresh();
    } catch {
      setError({ message: 'Error de conexión. Por favor, intentá de nuevo.', limited: false });
    } finally {
      setLoading(false);
    }
  };

  return (
    <PasswordLinkCard
      title={brand ? `Iniciá sesión en ${brand.name}` : 'Iniciá sesión'}
      lead="Usá tu correo y tu contraseña para entrar."
    >
      {passwordSet && !error && (
        <Banner tone="success" title="Listo, ya podés iniciar sesión">
          Cambiaste tu contraseña. Entrá con la nueva.
        </Banner>
      )}

      {error && (
        <Banner tone={error.limited ? 'warning' : 'danger'} title={error.limited ? 'Demasiados intentos' : undefined}>
          {error.message}
        </Banner>
      )}

      <form onSubmit={handleSubmit} className="space-y-4">
        <div>
          <label htmlFor="login-email" className={FIELD_LABEL_CLASS}>
            Correo electrónico
          </label>
          <input
            id="login-email"
            type="email"
            autoComplete="username"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="nombre@empresa.com"
            aria-invalid={error && !error.limited ? 'true' : undefined}
            className={FIELD_INPUT_CLASS}
            required
          />
        </div>

        <PasswordField
          id="login-password"
          label="Contraseña"
          value={password}
          onChange={setPassword}
          autoComplete="current-password"
          invalid={!!error && !error.limited}
        />
        <div className="-mt-1 flex justify-end">
          <Link href="/olvide-contrasena" className={LINK_CLASS}>
            ¿Olvidaste tu contraseña?
          </Link>
        </div>

        <button type="submit" disabled={loading} className={SUBMIT_CLASS}>
          {loading ? 'Iniciando sesión...' : 'Iniciar sesión'}
        </button>
      </form>
    </PasswordLinkCard>
  );
}
