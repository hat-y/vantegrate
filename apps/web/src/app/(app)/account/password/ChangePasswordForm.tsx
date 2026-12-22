'use client';

import React, { useId, useMemo, useState } from 'react';
import { useClientBrand } from '@/core/auth/clientBrand';
import { PasswordField } from '@/core/auth/passwordLink/PasswordField';
import { PasswordStrengthMeter } from '@/core/auth/passwordLink/PasswordStrengthMeter';
import { estimatePasswordStrength, isPasswordAcceptable } from '@/core/auth/passwordStrength';

const SUBMIT_CLASS =
  'inline-flex h-11 w-full items-center justify-center rounded-lg border border-primary bg-primary text-[15px] font-semibold text-surface transition-colors hover:bg-primary-strong disabled:cursor-not-allowed disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2';

export function ChangePasswordForm({
  forced,
  email,
  embedded = false,
}: {
  forced: boolean;
  email?: string;
  /** Inside «Mi perfil › Seguridad»: no card of its own and a section-level heading. */
  embedded?: boolean;
}) {
  const ids = useId();
  const brand = useClientBrand();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const strength = useMemo(
    () => estimatePasswordStrength(next, { email, tenant: brand?.slug }),
    [next, email, brand?.slug],
  );
  const mismatch = confirm.length > 0 && confirm !== next;
  const same = next.length > 0 && next === current;
  const canSave =
    current.length > 0 && isPasswordAcceptable(strength) && confirm === next && !same && !loading;
  const hintId = `${ids}-hint`;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!canSave) return;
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
      window.location.assign('/inicio');
    } catch {
      setError('Error de conexión. Por favor, intentá de nuevo.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div
      className={
        embedded
          ? undefined
          : 'mx-auto max-w-md rounded-2xl border border-border-subtle bg-surface p-6 shadow-card sm:p-8'
      }
    >
      {embedded ? (
        <h3 className="font-display text-base font-semibold text-text-main">Cambiar contraseña</h3>
      ) : (
        <h1 className="font-display text-2xl font-semibold tracking-tight text-text-main">
          Cambiar contraseña
        </h1>
      )}
      <p className="mt-2 mb-6 text-sm text-text-muted">
        {forced
          ? 'Tu contraseña es temporal. Elegí una nueva para seguir usando Vantegrate.'
          : 'Al cambiarla se cierran tus otras sesiones abiertas.'}
      </p>

      {error && (
        <div
          role="alert"
          className="mb-6 rounded-lg border border-status-danger/25 bg-status-danger-soft p-4 text-sm font-medium text-status-danger"
        >
          {error}
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-5" noValidate>
        <PasswordField
          id={`${ids}-current`}
          label="Contraseña actual"
          value={current}
          onChange={setCurrent}
          autoComplete="current-password"
        />
        <div>
          <PasswordField
            id={`${ids}-new`}
            label="Nueva contraseña"
            value={next}
            onChange={setNext}
            autoComplete="new-password"
            describedBy={hintId}
          />
          <PasswordStrengthMeter strength={strength} clientName={brand?.name} hintId={hintId} />
          {same ? (
            <p role="alert" className="mt-2 text-[13px] font-medium text-status-danger">
              La nueva contraseña debe ser distinta de la actual.
            </p>
          ) : null}
        </div>
        <div>
          <PasswordField
            id={`${ids}-confirm`}
            label="Repetir nueva contraseña"
            value={confirm}
            onChange={setConfirm}
            autoComplete="new-password"
            invalid={mismatch}
          />
          {mismatch ? (
            <p role="alert" className="mt-1 text-[13px] font-medium text-status-danger">
              La confirmación no coincide con la nueva contraseña.
            </p>
          ) : null}
        </div>
        <button type="submit" disabled={!canSave} className={embedded ? `${SUBMIT_CLASS} sm:h-9` : SUBMIT_CLASS}>
          {loading ? 'Guardando...' : 'Cambiar contraseña'}
        </button>
      </form>
    </div>
  );
}
