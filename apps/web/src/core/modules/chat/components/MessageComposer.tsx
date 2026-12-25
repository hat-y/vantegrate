'use client';

/**
 * MessageComposer — input de mensajes outbound del agente.
 *
 * Reglas de negocio (REQ-MUT-001-03 / 04 / 05):
 *   - Para poder enviar mensajes hay que estar en HITL=true.
 *   - HITL se toma desde el header o desde acá (HitlControlButton).
 *   - Si no se puede responder, en lugar de la caja va una sola frase que dice por qué.
 *   - Hay un cooldown de 30s entre mensajes del mismo agente.
 *
 * RBAC: tool.chat-console-send:execute gates the composer + send button,
 * fail-closed (loading, /me error or empty set is not a grant).
 */

import React, { useLayoutEffect, useRef, useState } from 'react';
import { Send } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import type { ChatConversationDto } from '@vantegrate/api-types';
import HitlControlButton from './HitlControlButton';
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
  /** What «Tomar el control», offered here, tells the rest of the thread. */
  onHitlChange?: (next: boolean) => void;
  onHitlPendingChange?: (pending: boolean) => void;
  onConversation?: (conversation: ChatConversationDto) => void;
}

export default function MessageComposer({
  conversationId,
  isHumanInTheLoop: hitl,
  lastMessageDate,
  replyWindowClosed = false,
  controlPending = false,
  onHitlChange,
  onHitlPendingChange,
  onConversation,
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
  // The button that takes control stays until the server answers: it holds its own failure.
  const [takingHere, setTakingHere] = useState(false);

  const canSend = canUseChatTool(perms, CHAT_TOOL.send);
  const showSendControls = permsLoading || canSend;
  const isLive = isLiveForIntervention(lastMessageDate);
  const cannotAnswer = replyWindowClosed
    ? REPLY_WINDOW_CLOSED_COPY
    : isLive
      ? null
      : hitl
        ? REPLY_WINDOW_CLOSED_COPY
        : WINDOW_EXPIRED_COPY;
  const unanswerable = permsLoading ? null : cannotAnswer;
  const needsControl = !permsLoading && !unanswerable && (!hitl || takingHere);
  const boxShown = showSendControls && !unanswerable && !needsControl;

  // Growing reply box: follows its content, capped at half the thread height (a third on a
  // phone, where the keyboard takes the rest).
  useLayoutEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    const fit = () => {
      el.style.height = 'auto';
      const thread = el.closest<HTMLElement>('[data-chat-thread]');
      const share = phone ? 3 : 2;
      const max = thread && thread.clientHeight > 0 ? Math.floor(thread.clientHeight / share) : 160;
      el.style.height = `${Math.min(el.scrollHeight, max)}px`;
      el.style.overflowY = el.scrollHeight > max ? 'auto' : 'hidden';
    };
    fit();
    if (typeof ResizeObserver === 'undefined') return;
    // The frame may still be settling on the first pass: a new width wraps the text again.
    const thread = el.closest<HTMLElement>('[data-chat-thread]');
    let size = `${el.clientWidth}x${thread?.clientHeight}`;
    const ro = new ResizeObserver(() => {
      const next = `${el.clientWidth}x${thread?.clientHeight}`;
      if (next === size) return;
      size = next;
      fit();
    });
    ro.observe(el);
    if (thread) ro.observe(thread);
    return () => ro.disconnect();
  }, [text, phone, boxShown]);

  async function send() {
    const trimmed = text.trim();
    if (!trimmed || sending || controlPending) return;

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
    ? 'Cargando permisos…'
    : controlPending
      ? 'Cambiando el control…'
      : 'Escribí una respuesta…';

  const disabledAll = !canSend || permsLoading || controlPending;
  const sendDisabled = disabledAll || sending || text.trim().length === 0;

  const shell = (children: React.ReactNode) => (
    <div
      className={`flex shrink-0 flex-col gap-1.5 border-t border-border-subtle bg-surface pt-2 pb-[calc(0.5rem+env(safe-area-inset-bottom))] ${
        phone ? 'px-4' : 'px-3'
      }`}
    >
      {children}
    </div>
  );
  const sentence = (words: string) => (
    <p role="status" data-testid="composer-notice" className="px-1 py-1 text-sm text-text-muted">
      {words}
    </p>
  );

  const permsFailed = perms.error ? (
    <p role="alert" className="px-1 text-xs text-status-danger">
      {PERMISSIONS_FAILED}
    </p>
  ) : null;
  if (!showSendControls) {
    return shell(
      <>
        {permsFailed}
        <p className="px-1 py-1 text-sm text-text-muted">
          Solo lectura: no podés enviar mensajes en esta conversación.
        </p>
      </>,
    );
  }
  if (unanswerable) return shell(sentence(unanswerable));
  if (needsControl) {
    if (!canUseChatTool(perms, CHAT_TOOL.takeControl) && !takingHere) {
      return shell(sentence('Para responder, alguien tiene que tomar el control. No tenés permiso para hacerlo.'));
    }
    return shell(
      <>
        {sentence(takingHere ? 'Tomando el control…' : 'Para responder, tomá el control: el bot deja de contestar.')}
        <HitlControlButton
          wide
          busy={controlPending && !takingHere}
          conversationId={conversationId}
          isHumanInTheLoop={hitl}
          lastMessageDate={lastMessageDate}
          onHitlChange={onHitlChange}
          onPendingChange={(pending) => {
            setTakingHere(pending);
            onHitlPendingChange?.(pending);
          }}
          onConversation={onConversation}
        />
      </>,
    );
  }

  const field = (
    <div
      className={`min-w-0 rounded-xl border border-border-subtle bg-surface-alt px-2.5 transition-colors focus-within:border-primary focus-within:bg-surface ${
        phone ? 'flex-1 py-2.5' : 'py-1.5'
      }`}
    >
      <textarea
        ref={textareaRef}
        id={`composer-${conversationId}`}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={onKeyDown}
        rows={1}
        placeholder={composerPlaceholder}
        disabled={disabledAll}
        // Disabled, it would lose the focus and the phone would close its keyboard after each message.
        readOnly={sending}
        className={`block w-full resize-none border-0 bg-transparent p-0 text-text-main outline-none placeholder:text-text-placeholder disabled:cursor-not-allowed ${
          phone ? 'min-h-6 text-base leading-6' : 'min-h-5 text-sm leading-5'
        }`}
      />
    </div>
  );
  const button = (
    <button
      type="button"
      onClick={send}
      // The box keeps the focus, so the keyboard stays and nothing moves under the finger.
      onPointerDown={(e) => e.preventDefault()}
      disabled={sendDisabled}
      aria-label="Enviar mensaje"
      aria-busy={sending}
      className={`inline-flex shrink-0 items-center justify-center gap-2 border border-primary bg-primary text-xs font-semibold text-text-main hover:bg-primary-soft disabled:cursor-not-allowed disabled:border-border-subtle disabled:bg-surface-alt disabled:text-text-muted ${
        phone ? 'h-11 w-11 rounded-full' : 'h-8 rounded-lg px-3'
      }`}
    >
      <Send className={phone ? 'h-5 w-5' : 'h-4 w-4'} aria-hidden />
      {phone ? null : sending ? 'Enviando…' : 'Enviar'}
    </button>
  );

  return shell(
    <>
      {permsFailed}
      {error && (
        <div
          className="rounded-lg border border-status-danger bg-status-danger-soft px-3 py-2 text-xs text-status-danger"
          role="alert"
        >
          {error}
        </div>
      )}
      <label className="sr-only" htmlFor={`composer-${conversationId}`}>
        Mensaje
      </label>
      {phone ? (
        <div className="flex items-end gap-2">
          {field}
          {button}
        </div>
      ) : (
        <>
          {field}
          <div className="flex items-center gap-2 text-xs text-text-muted">
            <span className="min-w-0 flex-1">
              {keyboard === 'none' ? 'Enter envía' : 'Enter envía · Shift+Enter nueva línea'}
              {' '}
              · <span className="font-medium text-text-main">Sesión humana</span>
            </span>
            {button}
          </div>
        </>
      )}
    </>,
  );
}
