'use client';

import React, { useId, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useToast } from '@/core/components/ui/Toast';
import { renameSelf } from '@/core/account/client';
import {
  DISPLAY_NAME_INVALID_MESSAGE,
  DISPLAY_NAME_MAX,
  validDisplayName,
} from '@/core/account/displayName';
import type { SetupApiError } from '@/core/setup/permissions/types';

const SUBMIT_CLASS =
  'inline-flex h-11 w-full items-center justify-center rounded-lg border border-primary bg-primary text-[15px] font-semibold text-surface transition-colors hover:bg-primary-strong disabled:cursor-not-allowed disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2';
const INPUT_CLASS =
  'w-full px-3 py-2.5 bg-surface border border-border-subtle rounded-lg text-sm text-text-main placeholder:text-text-placeholder focus:outline-none focus:ring-2 focus:ring-primary focus:border-primary';

/** «Tu nombre» (user-profile S2): the person edits the name shown in the user menu. */
export function DisplayNameForm({ initialName }: { initialName: string }) {
  const id = useId();
  const router = useRouter();
  const { toast } = useToast();
  const [saved, setSaved] = useState(initialName);
  const [name, setName] = useState(initialName);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const valid = validDisplayName(name);
  const canSave = valid !== null && valid !== saved && !loading;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (valid === null) {
      setError(DISPLAY_NAME_INVALID_MESSAGE);
      return;
    }
    if (!canSave) return;
    setLoading(true);
    try {
      const res = await renameSelf(valid);
      setSaved(res.displayName);
      setName(res.displayName);
      toast({ title: 'Guardamos tu nombre', type: 'success' });
      // The (app) layout reads /me on the server: refresh it so the user menu shows the new name.
      router.refresh();
    } catch (err) {
      const e = err as SetupApiError;
      setError(
        e.status === 400
          ? DISPLAY_NAME_INVALID_MESSAGE
          : 'No se pudo guardar tu nombre. Intentá de nuevo.',
      );
    } finally {
      setLoading(false);
    }
  };

  return (
    <section
      aria-labelledby={`${id}-title`}
      className="mx-auto max-w-md rounded-2xl border border-border-subtle bg-surface p-6 shadow-card sm:p-8"
    >
      <h2 id={`${id}-title`} className="font-display text-xl font-semibold tracking-tight text-text-main">
        Tu nombre
      </h2>
      <p className="mt-2 mb-6 text-sm text-text-muted">
        Es el nombre que ves arriba a la derecha y que ven los demás.
      </p>
      {error ? (
        <div
          role="alert"
          className="mb-6 rounded-lg border border-status-danger/25 bg-status-danger-soft p-4 text-sm font-medium text-status-danger"
        >
          {error}
        </div>
      ) : null}
      <form onSubmit={handleSubmit} className="space-y-5" noValidate>
        <div>
          <label
            htmlFor={`${id}-name`}
            className="mb-1.5 block text-xs font-semibold uppercase tracking-wider text-text-muted"
          >
            Nombre
          </label>
          <input
            id={`${id}-name`}
            type="text"
            autoComplete="name"
            value={name}
            maxLength={DISPLAY_NAME_MAX * 2}
            onChange={(e) => {
              setName(e.target.value);
              setError(null);
            }}
            className={INPUT_CLASS}
          />
        </div>
        <button type="submit" disabled={!canSave} className={SUBMIT_CLASS}>
          {loading ? 'Guardando...' : 'Guardar nombre'}
        </button>
      </form>
    </section>
  );
}
