'use client';

import React, { useState, useSyncExternalStore } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import { useRouter } from 'next/navigation';

const subscribeNever = () => () => {};

export default function LoginPage() {
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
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
        setError(data.error || 'No se pudo iniciar sesión. Intentá de nuevo.');
        return;
      }

      // Stage 7B-1: the back sets `vantegrate_session` as an httpOnly
      // cookie via Set-Cookie on this response. The browser no longer
      // needs to (and must not) write the token via document.cookie.

      router.push('/inicio');
      router.refresh();
    } catch {
      setError('Error de conexión. Por favor, intentá de nuevo.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <main className="min-h-screen flex items-center justify-center bg-background text-text-main relative overflow-hidden">
      {/* Background Glows */}

      <div className="w-full max-w-md p-8 bg-surface border border-border-subtle shadow-card rounded-2xl">
        <div className="text-center mb-8">
          {/* Logo Image */}
          <Image
            src="/logo.png"
            alt="Logo de Vantegrate"
            width={160}
            height={64}
            priority
            className="h-16 w-auto mx-auto mb-4 object-contain"
            onError={(e) => {
              // Fallback to text icon if image doesn't load.
              // next/image exposes the underlying <img> via currentTarget.
              const img = e.currentTarget as HTMLImageElement;
              img.style.display = 'none';
              const fallback = document.getElementById('logo-fallback');
              if (fallback) fallback.style.display = 'inline-flex';
            }}
          />
          <div
            id="logo-fallback"
            style={{ display: 'none' }}
            className="inline-flex items-center justify-center w-12 h-12 rounded-2xl bg-primary text-white font-extrabold text-xl shadow-sm mb-4"
          >
            V
          </div>
          <h1 className="font-display text-2xl font-semibold tracking-tight text-text-main">
                Vantegrate OS
              </h1>
          <p className="text-sm text-text-muted mt-2">
            Inicia sesión para acceder a tu consola
          </p>
        </div>

        {passwordSet && !error && (
          <div
            role="status"
            className="mb-6 p-4 bg-status-success-soft border border-status-success/25 text-status-success text-sm rounded-xl font-medium"
          >
            Listo, ya podés iniciar sesión
          </div>
        )}

        {error && (
          <div
            role="alert"
            className="mb-6 p-4 bg-status-danger-soft border border-status-danger/25 text-status-danger text-sm rounded-xl font-medium"
          >
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-6">
          <div>
            <label
              htmlFor="login-email"
              className="block text-xs font-semibold text-text-muted uppercase tracking-wider mb-2"
            >
              Correo electrónico
            </label>
            <input
              id="login-email"
              type="email"
              autoComplete="username"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="nombre@empresa.com"
              className="w-full px-4 py-3 bg-surface border border-border-subtle rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-primary focus:border-primary text-text-main placeholder:text-text-placeholder transition-all"
              required
            />
          </div>

          <div>
            <label
              htmlFor="login-password"
              className="block text-xs font-semibold text-text-muted uppercase tracking-wider mb-2"
            >
              Contraseña
            </label>
            <input
              id="login-password"
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••••"
              className="w-full px-4 py-3 bg-surface border border-border-subtle rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-primary focus:border-primary text-text-main placeholder:text-text-placeholder transition-all"
              required
            />
            <div className="mt-2 text-right">
              <Link
                href="/olvide-contrasena"
                className="text-xs font-semibold text-primary hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-primary rounded"
              >
                ¿Olvidaste tu contraseña?
              </Link>
            </div>
          </div>

          <button
            type="submit"
            disabled={loading}
            className="w-full py-3 bg-primary hover:bg-primary/90 disabled:bg-surface-alt disabled:text-text-muted disabled:cursor-not-allowed text-white rounded-xl text-sm font-semibold shadow-sm transition-all duration-200"
          >
            {loading ? 'Iniciando sesión...' : 'Entrar'}
          </button>
        </form>

        <div className="mt-8 text-center border-t border-border-subtle pt-6">
          <p className="text-xs text-text-muted">
            Consola de Vantegrate OS
          </p>
        </div>
      </div>
    </main>
  );
}
