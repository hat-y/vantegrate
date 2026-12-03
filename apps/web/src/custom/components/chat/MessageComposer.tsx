'use client';

/**
 * MessageComposer — input de mensajes outbound del agente.
 *
 * Reglas de negocio (REQ-MUT-001-03 / 04 / 05):
 *   - Para poder enviar mensajes hay que estar en HITL=true.
 *   - HITL se toma desde el header (HitlControlButton).
 *   - Hay un cooldown de 30s entre mensajes del mismo agente.
 *
 * RBAC: chat:send gates the composer + send button.
 * Empty permissions set → fail-open (same as App Launcher).
 */

import React, { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useEffectivePermissions } from '@/core/auth/useEffectivePermissions';
import {
  interventionWindowErrorMessage,
  isLiveForIntervention,
  WINDOW_EXPIRED_COPY,
} from '@/custom/lib/chatInterventionWindow';

interface MessageComposerProps {
  conversationId: string;
  isHumanInTheLoop: boolean;
  lastMessageDate: string | null;
}

function canGrant(
  permissions: ReadonlySet<string>,
  key: string,
): boolean {
  if (permissions.size === 0) return true;
  return permissions.has(key);
}

export default function MessageComposer({
  conversationId,
  isHumanInTheLoop: hitl,
  lastMessageDate,
}: MessageComposerProps) {
  const router = useRouter();
  const { permissions, loading: permsLoading } = useEffectivePermissions();
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const canSend = canGrant(permissions, 'chat:send');
  const showSendControls = permsLoading || canSend;
  const isLive = isLiveForIntervention(lastMessageDate);
  const takeBlockedByWindow = !hitl && !isLive;

  async function send() {
    const trimmed = text.trim();
    if (!trimmed || sending) return;
    if (!canSend) {
      setError('No tenés permiso para enviar mensajes.');
      return;
    }
    if (!hitl) {
      setError('Tomá el control (arriba a la derecha) antes de enviar.');
      return;
    }
    if (!isLive) {
      setError(WINDOW_EXPIRED_COPY);
      return;
    }

    setSending(true);
    setError(null);
    try {
      const res = await fetch(`/api/chat/messages/${conversationId}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: trimmed }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as {
          error?: string;
        };
        if (res.status === 403) {
          throw new Error('No tenés permiso para enviar mensajes.');
        }
        const windowMsg = interventionWindowErrorMessage(data.error);
        if (windowMsg) throw new Error(windowMsg);
        throw new Error(data.error || `Error ${res.status}`);
      }
      setText('');
      router.refresh();
    } catch (err: unknown) {
      const message =
        err instanceof Error &&
        (err.message.startsWith('No tenés') ||
          err.message === WINDOW_EXPIRED_COPY ||
          err.message.startsWith('Tomá el control'))
          ? err.message
          : 'No se pudo enviar el mensaje. Por favor, intenta nuevamente.';
      setError(message);
    } finally {
      setSending(false);
    }
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void send();
    }
  }

  const composerPlaceholder = !canSend
    ? 'Sin permiso para responder'
    : takeBlockedByWindow
      ? 'Ventana de 24 h vencida'
      : hitl
        ? 'Escribí una respuesta…'
        : 'Tomá el control arriba a la derecha para responder';

  return (
    <div className="border-t border-border-subtle bg-surface px-4 py-3">
      {takeBlockedByWindow && (
        <div
          className="mb-2.5 px-3 py-2 bg-surface-alt border border-border-subtle text-text-muted text-xs rounded-lg"
          role="status"
        >
          {WINDOW_EXPIRED_COPY}
        </div>
      )}

      {error && (
        <div className="mb-2.5 px-3 py-2 bg-red-50 border border-red-200 text-red-700 text-xs rounded-lg flex items-start gap-2">
          <svg
            className="w-4 h-4 mt-0.5 flex-shrink-0"
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
            strokeWidth={2}
            aria-hidden
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z"
            />
          </svg>
          <span>{error}</span>
        </div>
      )}

      {showSendControls ? (
        <div className="flex items-end gap-2">
          <label className="sr-only" htmlFor={`composer-${conversationId}`}>
            Mensaje
          </label>
          <div className="flex-1 min-w-0 min-h-11 rounded-xl border border-border-subtle bg-surface-alt px-3.5 flex items-center focus-within:border-primary focus-within:bg-surface focus-within:ring-1 focus-within:ring-primary/30 transition-all">
            <textarea
              id={`composer-${conversationId}`}
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={onKeyDown}
              rows={1}
              placeholder={composerPlaceholder}
              disabled={!hitl || sending || !canSend || permsLoading || !isLive}
              className="w-full bg-transparent border-none focus:ring-0 text-[14px] leading-5 py-2.5 px-0 resize-none placeholder:text-text-muted disabled:opacity-60 text-text-main max-h-28 overflow-y-auto"
            />
          </div>

          <button
            type="button"
            onClick={send}
            disabled={
              !hitl ||
              sending ||
              text.trim().length === 0 ||
              !canSend ||
              permsLoading ||
              !isLive
            }
            className="flex-shrink-0 self-end h-11 w-11 bg-primary text-white rounded-xl hover:bg-primary/90 disabled:bg-slate-300 disabled:cursor-not-allowed transition-all flex items-center justify-center"
            aria-label="Enviar mensaje"
          >
            {sending ? (
              <svg
                className="w-4 h-4 animate-spin"
                fill="none"
                viewBox="0 0 24 24"
                aria-hidden
              >
                <circle
                  className="opacity-25"
                  cx="12"
                  cy="12"
                  r="10"
                  stroke="currentColor"
                  strokeWidth="4"
                />
                <path
                  className="opacity-75"
                  fill="currentColor"
                  d="M4 12a8 8 0 018-8v4a4 4 0 00-4 4H4z"
                />
              </svg>
            ) : (
              <svg
                className="w-4 h-4"
                fill="currentColor"
                viewBox="0 0 24 24"
                aria-hidden
              >
                <path d="M2.01 21L23 12 2.01 3 2 10l15 2-15 2z" />
              </svg>
            )}
          </button>
        </div>
      ) : (
        <p className="text-sm text-text-muted px-1 py-2">
          Solo lectura: no podés enviar mensajes en esta conversación.
        </p>
      )}

      {showSendControls ? (
        <p className="mt-1.5 text-[10px] text-text-muted px-0.5">
          Enter envía · Shift+Enter nueva línea
          {hitl ? (
            <>
              {' '}
              · <span className="text-primary font-medium">Sesión humana</span>
            </>
          ) : null}
        </p>
      ) : null}
    </div>
  );
}
