'use client';

import React, { useState } from 'react';

/** Mirrors the backend policy (ADR-0001 D68): the server stays the authority. */
export const MIN_NEW_PASSWORD_CHARS = 12;

const INPUT_CLASS =
  'w-full px-4 py-3 bg-surface border border-border-subtle rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-primary focus:border-primary text-text-main placeholder:text-text-placeholder transition-all';
const LABEL_CLASS =
  'block text-xs font-semibold text-text-muted uppercase tracking-wider mb-2';

export function ChangePasswordForm({ forced }: { forced: boolean }) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if ([...next].length < MIN_NEW_PASSWORD_CHARS) {
      setError(`La nueva contraseña debe tener al menos ${MIN_NEW_PASSWORD_CHARS} caracteres.`);
      return;
    }
    if (next === current) {
      setError('La nueva contraseña debe ser distinta de la actual.');
      return;
    }
    if (next !== confirm) {
      setError('La confirmación no coincide con la nueva contraseña.');
      return;
    }
    setLoading(true);
    try {
      const res = await fetch('/api/auth/password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ currentPassword: current, newPassword: next }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setError(data.error || 'No se pudo cambiar la contraseña. Intentá de nuevo.');
        return;
      }
      // Hard navigation: the (app) layout must re-read /me (the gate is gone) and the
      // workspace starts clean.
      window.location.assign('/dashboard');
    } catch {
      setError('Error de conexión. Por favor, intentá de nuevo.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="mx-auto max-w-md rounded-2xl border border-border-subtle bg-surface p-8 shadow-card">
      <h1 className="font-display text-2xl font-semibold tracking-tight text-text-main">
        Cambiar contraseña
      </h1>
      <p className="mt-2 mb-6 text-sm text-text-muted">
        {forced
          ? 'Tu contraseña es temporal. Elegí una nueva para seguir usando Vantegrate.'
          : 'Al cambiarla se cierran tus otras sesiones abiertas.'}
      </p>

      {error && (
        <div
          role="alert"
          className="mb-6 p-4 bg-status-danger-soft border border-status-danger/25 text-status-danger text-sm rounded-xl font-medium"
        >
          {error}
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-5">
        <div>
          <label htmlFor="current-password" className={LABEL_CLASS}>
            Contraseña actual
          </label>
          <input
            id="current-password"
            type="password"
            autoComplete="current-password"
            value={current}
            onChange={(e) => setCurrent(e.target.value)}
            className={INPUT_CLASS}
            required
          />
        </div>
        <div>
          <label htmlFor="new-password" className={LABEL_CLASS}>
            Nueva contraseña
          </label>
          <input
            id="new-password"
            type="password"
            autoComplete="new-password"
            value={next}
            onChange={(e) => setNext(e.target.value)}
            aria-describedby="new-password-help"
            className={INPUT_CLASS}
            required
          />
          <p id="new-password-help" className="mt-1 text-xs text-text-muted">
            Al menos {MIN_NEW_PASSWORD_CHARS} caracteres, distinta de la actual y de tu correo.
          </p>
        </div>
        <div>
          <label htmlFor="confirm-password" className={LABEL_CLASS}>
            Repetir nueva contraseña
          </label>
          <input
            id="confirm-password"
            type="password"
            autoComplete="new-password"
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            className={INPUT_CLASS}
            required
          />
        </div>
        <button
          type="submit"
          disabled={loading}
          className="w-full py-3 bg-primary hover:bg-primary/90 disabled:bg-surface-alt disabled:text-text-muted disabled:cursor-not-allowed text-white rounded-xl text-sm font-semibold shadow-sm transition-all duration-200"
        >
          {loading ? 'Guardando...' : 'Cambiar contraseña'}
        </button>
      </form>
    </div>
  );
}
