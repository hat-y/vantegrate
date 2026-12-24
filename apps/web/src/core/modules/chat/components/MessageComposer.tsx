'use client';

/**
 * MessageComposer — input de mensajes outbound del agente.
 *
 * Reglas de negocio (REQ-MUT-001-03 / 04 / 05):
 *   - Para poder enviar mensajes hay que estar en HITL=true.
 *   - HITL se toma desde el header (HitlControlButton).
 *   - Hay un cooldown de 30s entre mensajes del mismo agente.
 *
 * RBAC: tool.chat-console-send:execute gates the composer + send button,
 * fail-closed (loading, /me error or empty set is not a grant).
 */

import React, { useLayoutEffect, useRef, useState } from 'react';
import { Send } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { chatKeys } from '@/core/modules/chat/lib/chatConsoleQueries';
import { useEffectivePermissions } from '@/core/auth/useEffectivePermissions';
import { SafeError, errorText, userMessage } from '@/core/lib/errors/userError';
import { useKeyboard } from '@/core/lib/shortcuts';
import { useChatConsoleChrome } from './ChatConsoleChrome';
import { CHAT_TOOL, canUseChatTool } from '@/core/modules/chat/lib/chatToolGate';
import { REPLY_WINDOW_CLOSED_COPY } from '@/core/modules/chat/lib/chatReplyWindow';
import { EMAIL_READ_ONLY_COPY } from '@/core/modules/chat/lib/emailMessage';
import {
  interventionWindowErrorMessage,
  isLiveForIntervention,
  WINDOW_EXPIRED_COPY,
} from '@/core/modules/chat/lib/chatInterventionWindow';

const SEND_FAILED = 'No se pudo enviar el mensaje. Intentá de nuevo.';
const PERMISSIONS_FAILED = 'No se pudieron cargar tus permisos. Recargá la página.';

interface MessageComposerProps {
  conversationId: string;
  isHumanInTheLoop: boolean;
  lastMessageDate: string | null;
  /** WhatsApp 24 h reply window ran out: only the contact can reopen it. */
  replyWindowClosed?: boolean;
  /** Take / return control is still in flight: sending would race it. */
  controlPending?: boolean;
}

export default function MessageComposer({
  conversationId,
  isHumanInTheLoop: hitl,
  lastMessageDate,
  replyWindowClosed = false,
  controlPending = false,
}: MessageComposerProps) {
  const queryClient = useQueryClient();
  const perms = useEffectivePermissions();
  const permsLoading = perms.loading;
  const [text, setText] = useState('');
  const keyboard = useKeyboard();
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { breakpoint } = useChatConsoleChrome();
  const phone = breakpoint === 'phone';
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  // Growing reply box: follows its content, capped at half the thread height.
  useLayoutEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    const fit = () => {
      el.style.height = 'auto';
      const thread = el.closest<HTMLElement>('[data-chat-thread]');
      const max = thread && thread.clientHeight > 0 ? Math.floor(thread.clientHeight / 2) : 160;
      el.style.height = `${Math.min(el.scrollHeight, max)}px`;
      el.style.overflowY = el.scrollHeight > max ? 'auto' : 'hidden';
    };
    fit();
    if (typeof ResizeObserver === 'undefined') return;
    // The frame may still be settling on the first pass: a new width wraps the text again.
    let width = el.clientWidth;
    const ro = new ResizeObserver(() => {
      if (el.clientWidth === width) return;
      width = el.clientWidth;
      fit();
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [text]);

  const canSend = canUseChatTool(perms, CHAT_TOOL.send);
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
    if (controlPending) return;
    if (!hitl) {
      setError('Tomá el control (arriba a la derecha) antes de enviar.');
      return;
    }
    if (replyWindowClosed) {
      setError(REPLY_WINDOW_CLOSED_COPY);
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
          message?: string;
          error?: string;
          code?: string;
        };
        const detail = data.message ?? data.error;
        const code = data.code ?? data.error;
        if (res.status === 403) {
          throw new SafeError('No tenés permiso para enviar mensajes.');
        }
        if (res.status === 409 && code === 'CHANNEL_READ_ONLY') {
          throw new SafeError(EMAIL_READ_ONLY_COPY);
        }
        const windowMsg = interventionWindowErrorMessage(detail);
        if (windowMsg) throw new SafeError(windowMsg);
        throw new SafeError(errorText({ status: res.status, code, detail, fallback: SEND_FAILED }));
      }
      setText('');
      void queryClient.invalidateQueries({ queryKey: chatKeys.thread(conversationId) });
    } catch (err: unknown) {
      setError(userMessage(err, SEND_FAILED));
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
    ? perms.error
      ? 'No disponible'
      : 'Sin permiso para responder'
    : replyWindowClosed
      ? 'Ventana de respuesta cerrada'
      : controlPending
        ? 'Cambiando el control…'
        : takeBlockedByWindow
          ? 'Ventana de 24 h vencida'
          : hitl
            ? 'Escribí una respuesta…'
            : 'Tomá el control arriba a la derecha para responder';

  const disabledAll = !hitl || sending || !canSend || permsLoading || !isLive || replyWindowClosed || controlPending;
  const sendDisabled = disabledAll || text.trim().length === 0;

  return (
    <div className="flex shrink-0 flex-col gap-1.5 border-t border-border-subtle bg-surface px-3 pt-2 pb-[calc(0.5rem+env(safe-area-inset-bottom))]">
      {takeBlockedByWindow && !replyWindowClosed && showSendControls && (
        <div
          className="rounded-lg border border-border-subtle bg-surface-alt px-3 py-2 text-xs text-text-muted"
          role="status"
        >
          {WINDOW_EXPIRED_COPY}
        </div>
      )}

      {error && (
        <div
          className="rounded-lg border border-status-danger bg-status-danger-soft px-3 py-2 text-xs text-status-danger"
          role="alert"
        >
          {error}
        </div>
      )}

      {perms.error ? (
        <p role="alert" className="text-xs text-status-danger">
          {PERMISSIONS_FAILED}
        </p>
      ) : null}

      {showSendControls ? (
        <>
          <label className="sr-only" htmlFor={`composer-${conversationId}`}>
            Mensaje
          </label>
          <div className="rounded-xl border border-border-subtle bg-surface-alt px-2.5 py-1.5 transition-colors focus-within:border-primary focus-within:bg-surface">
            <textarea
              ref={textareaRef}
              id={`composer-${conversationId}`}
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={onKeyDown}
              rows={1}
              placeholder={composerPlaceholder}
              disabled={disabledAll}
              className={`block w-full resize-none border-0 bg-transparent p-0 text-text-main outline-none placeholder:text-text-placeholder disabled:cursor-not-allowed ${
                phone ? 'min-h-6 text-base leading-6' : 'min-h-5 text-sm leading-5'
              }`}
            />
          </div>
          <div className="flex items-center gap-2 text-xs text-text-muted">
            <span className="min-w-0 flex-1">
              {keyboard === 'none' ? 'Enter envía' : 'Enter envía · Shift+Enter nueva línea'}
              {hitl ? (
                <>
                  {' '}
                  · <span className="font-medium text-text-main">Sesión humana</span>
                </>
              ) : null}
            </span>
            <button
              type="button"
              onClick={send}
              disabled={sendDisabled}
              aria-label="Enviar mensaje"
              className={`inline-flex shrink-0 items-center justify-center gap-2 rounded-lg border border-primary bg-primary px-3 text-xs font-semibold text-text-main hover:bg-primary-soft disabled:cursor-not-allowed disabled:border-border-subtle disabled:bg-surface-alt disabled:text-text-muted ${
                phone ? 'h-11 min-w-11 text-sm' : 'h-8'
              }`}
            >
              <Send className="h-4 w-4" aria-hidden />
              {sending ? 'Enviando…' : 'Enviar'}
            </button>
          </div>
        </>
      ) : (
        <p className="px-1 py-2 text-sm text-text-muted">
          Solo lectura: no podés enviar mensajes en esta conversación.
        </p>
      )}
    </div>
  );
}
