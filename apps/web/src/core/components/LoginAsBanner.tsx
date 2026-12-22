'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Eye } from 'lucide-react';
import { BackendError } from '@/core/lib/errors/userError';

/**
 * Fixed banner of a «Ver como» (login-as S2, S5): who is being viewed, that actions are real and
 * recorded in the administrator's name, and «Salir». While it is mounted (the tab is open) it
 * renews the view token through the BFF before it expires; there is no refresh cookie in a view.
 */

const REFRESH_PATH = '/api/auth/login-as/refresh';
const EXIT_PATH = '/api/auth/login-as/exit';
/** Renew when this share of the token lifetime has passed. */
const RENEW_AT = 0.8;
const RETRY_MS = 60_000;

interface ViewReply {
  expiresIn?: number;
  ended?: boolean;
  redirectTo?: string;
}

async function readReply(res: Response): Promise<ViewReply> {
  return ((await res.json().catch(() => ({}))) as ViewReply) ?? {};
}

export function LoginAsBanner({ userName }: { userName: string }) {
  const [leaving, setLeaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    let cancelled = false;
    const schedule = (ms: number) => {
      if (cancelled) return;
      timer.current = setTimeout(() => void renew(), ms);
    };
    const renew = async () => {
      try {
        const res = await fetch(REFRESH_PATH, { method: 'POST' });
        const body = await readReply(res);
        if (cancelled) return;
        if (res.ok) {
          schedule(Math.max(1, (body.expiresIn ?? 900) * RENEW_AT * 1000));
          return;
        }
        if (res.status === 401 && body.ended) {
          window.location.href = body.redirectTo ?? '/inicio';
          return;
        }
      } catch {
        // Network failure: the view may still be fine; try again soon.
      }
      schedule(RETRY_MS);
    };
    void renew();
    return () => {
      cancelled = true;
      if (timer.current) clearTimeout(timer.current);
    };
  }, []);

  const leave = useCallback(async () => {
    setLeaving(true);
    setFailed(false);
    try {
      const res = await fetch(EXIT_PATH, { method: 'POST' });
      if (!res.ok) throw new BackendError(res.status);
      const body = await readReply(res);
      window.location.href = body.redirectTo ?? '/inicio';
    } catch {
      setFailed(true);
      setLeaving(false);
    }
  }, []);

  return (
    <div
      role="region"
      aria-label="Sesión «Ver como»"
      className="fixed inset-x-0 bottom-0 z-[60] border-t-2 border-status-warning bg-status-warning-soft px-4 py-2 shadow-lg"
    >
      <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <p className="flex min-w-0 items-start gap-2 text-sm text-text-main">
          <Eye className="mt-0.5 size-4 shrink-0 text-status-warning" aria-hidden="true" />
          <span className="min-w-0 break-words">
            <b className="font-semibold">Estás viendo como {userName}</b>
            <span aria-hidden="true"> · </span>
            <span className="block sm:inline">Las acciones son reales y quedan registradas a tu nombre</span>
          </span>
        </p>
        <div className="flex items-center gap-3">
          {failed ? (
            <span role="alert" className="text-sm text-status-danger">
              No pudimos salir. Probá de nuevo.
            </span>
          ) : null}
          <button
            type="button"
            onClick={() => void leave()}
            disabled={leaving}
            className="inline-flex min-h-10 items-center rounded-lg border border-status-warning bg-surface px-4 text-sm font-semibold text-text-main hover:bg-surface-alt focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:opacity-60"
          >
            Salir
          </button>
        </div>
      </div>
    </div>
  );
}
