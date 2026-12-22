'use client';

import { BackendError, userMessage } from '@/core/lib/errors/userError';
import { useEffect, useState } from 'react';

type MeState = {
  permissions: ReadonlySet<string>;
  /** `user.role_key` from /me (`admin` | `operator` | `viewer`). */
  roleKey: string | null;
  loading: boolean;
  error: string | null;
};

/**
 * Loads effective permissions from /api/auth/me for Configuración de pestañas and
 * REQUIRED_PERMISSION enforcement in the App Launcher.
 */
export function useEffectivePermissions(): MeState {
  const [permissions, setPermissions] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [roleKey, setRoleKey] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch('/api/auth/me', { cache: 'no-store' });
        if (!res.ok) {
          throw new BackendError(res.status, null, 'No se pudieron cargar tus permisos.');
        }
        const body = (await res.json()) as {
          user?: { permissions?: string[]; role_key?: string };
        };
        const list = Array.isArray(body.user?.permissions)
          ? body.user.permissions
          : [];
        const nextRoleKey =
          typeof body.user?.role_key === 'string' &&
          body.user.role_key.trim().length > 0
            ? body.user.role_key
            : null;
        if (!cancelled) {
          setPermissions(new Set(list));
          setRoleKey(nextRoleKey);
          setError(null);
        }
      } catch (err) {
        if (!cancelled) {
          setError(userMessage(err, 'No se pudieron cargar tus permisos.'));
          // Fail-closed: no grants + `error` set. Consumers must treat
          // `error !== null` as "unknown permissions" and hide gated UI;
          // `permissions` is never populated from anything but /me.
          setPermissions(new Set());
          setRoleKey(null);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  return { permissions, roleKey, loading, error };
}
