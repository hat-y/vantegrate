'use client';

/**
 * HITL take/return control — lives in the thread header (top-right).
 */

import { useRef, useState } from 'react';
import { Bot } from 'lucide-react';
import type { ChatConversationDto } from '@vantegrate/api-types';
import { useEffectivePermissions } from '@/core/auth/useEffectivePermissions';
import { SafeError, errorText, userMessage } from '@/core/lib/errors/userError';
import { useChatConsoleChrome } from './ChatConsoleChrome';
import {
  interventionWindowErrorMessage,
  isLiveForIntervention,
  WINDOW_EXPIRED_COPY,
} from '@/core/modules/chat/lib/chatInterventionWindow';
import { CHAT_TOOL, canUseChatTool } from '@/core/modules/chat/lib/chatToolGate';

const CONTROL_FAILED = 'No se pudo cambiar el control. Intentá de nuevo.';

export interface HitlControlButtonProps {
  conversationId: string;
  isHumanInTheLoop: boolean;
  lastMessageDate: string | null;
  onHitlChange?: (next: boolean) => void;
  /** True while the take / return request is in flight (the composer waits for it). */
  onPendingChange?: (pending: boolean) => void;
  /**
   * The conversation the backend answered after take/return (T61, S37: taking
   * assigns it to the actor). The UI only reflects it.
   */
  onConversation?: (conversation: ChatConversationDto) => void;
  /** Full width and with its words, where the box to answer would be. */
  wide?: boolean;
  /** On a phone: whether the word fits beside the name (else an icon). Unset on the computer. */
  words?: boolean;
  /** Another control of the same conversation is in flight. */
  busy?: boolean;
}

export default function HitlControlButton({
  conversationId,
  isHumanInTheLoop: initialHitl,
  lastMessageDate,
  onHitlChange,
  onPendingChange,
  onConversation,
  wide = false,
  busy = false,
  words,
}: HitlControlButtonProps) {
  const { breakpoint } = useChatConsoleChrome();
  const touch = breakpoint === 'phone';
  const perms = useEffectivePermissions();
  const permsLoading = perms.loading;
  const [hitl, setHitl] = useState(initialHitl);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlightRef = useRef(false);

  const [prevInitial, setPrevInitial] = useState(initialHitl);
  if (prevInitial !== initialHitl && !pending) {
    setPrevInitial(initialHitl);
    setHitl(initialHitl);
  }

  const canToggle = canUseChatTool(perms, hitl ? CHAT_TOOL.returnControl : CHAT_TOOL.takeControl);
  if (permsLoading || !canToggle) return null;

  const isLive = isLiveForIntervention(lastMessageDate);
  const takeBlockedByWindow = !hitl && !isLive;
  const disabled =
    busy || pending || permsLoading || !canToggle || takeBlockedByWindow;

  const title = pending
    ? 'Cambiando…'
    : hitl
      ? 'Devolver el control al bot'
      : takeBlockedByWindow
        ? WINDOW_EXPIRED_COPY
        : 'Tomar el control de la conversación';

  const label = wide ? '' : words === true ? '' : words === false ? 'hidden' : '@max-[560px]:hidden';

  async function toggle() {
    if (inFlightRef.current || disabled) return;
    if (!canToggle) {
      setError(
        hitl
          ? 'No tenés permiso para devolver el control.'
          : 'No tenés permiso para tomar el control.',
      );
      return;
    }

    const next = !hitl;
    if (next && !isLive) {
      setError(WINDOW_EXPIRED_COPY);
      return;
    }

    inFlightRef.current = true;
    setHitl(next);
    onHitlChange?.(next);
    setPending(true);
    onPendingChange?.(true);
    setError(null);

    try {
      const res = await fetch(`/api/chat/hitl/${conversationId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ isHumanInTheLoop: next }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as {
          message?: string;
          error?: string;
          code?: string;
        };
        const detail = data.message ?? data.error;
        if (res.status === 403) {
          throw new SafeError(
            next
              ? 'No tenés permiso para tomar el control.'
              : 'No tenés permiso para devolver el control.',
          );
        }
        const windowMsg = interventionWindowErrorMessage(detail);
        if (windowMsg) throw new SafeError(windowMsg);
        throw new SafeError(
          errorText({ status: res.status, code: data.code, detail, fallback: CONTROL_FAILED }),
        );
      }
      const answered = (await res.json().catch(() => null)) as ChatConversationDto | null;
      if (answered && typeof answered.id === 'string') onConversation?.(answered);
    } catch (err: unknown) {
      setHitl(!next);
      onHitlChange?.(!next);
      setError(userMessage(err, CONTROL_FAILED));
    } finally {
      setPending(false);
      onPendingChange?.(false);
      inFlightRef.current = false;
    }
  }

  return (
    <div className={wide ? 'flex flex-col gap-1.5' : 'relative'}>
      <button
        type="button"
        onClick={toggle}
        disabled={disabled}
        title={title}
        aria-label={hitl ? 'Devolver' : wide ? 'Tomar el control' : 'Tomar'}
        aria-disabled={disabled}
        className={`${touch ? `h-11 text-sm ${words === undefined ? 'px-3.5' : 'min-w-11 px-2.5'}` : 'h-8 px-3 text-xs'} ${wide ? 'w-full' : ''} rounded-lg border font-semibold transition inline-flex items-center justify-center gap-2 ${
          hitl
            ? 'bg-primary-soft border-primary text-text-main hover:bg-primary-soft/80'
            : 'bg-primary border-primary text-text-main hover:bg-primary-soft'
        } ${
          pending || permsLoading
            ? 'opacity-70 cursor-wait'
            : takeBlockedByWindow
              ? 'opacity-50 cursor-not-allowed'
              : ''
        }`}
      >
        {pending ? (
          <>
            <svg
              className="w-3.5 h-3.5 animate-spin"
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
            <span className={label}>Cambiando…</span>
          </>
        ) : hitl ? (
          <>
            {words === undefined ? (
              <span className="relative flex h-2 w-2" aria-hidden>
                <span className="absolute inline-flex h-full w-full rounded-full bg-primary opacity-75 animate-ping" />
                <span className="relative inline-flex rounded-full h-2 w-2 bg-primary" />
              </span>
            ) : words ? null : (
              <Bot className="h-5 w-5" aria-hidden />
            )}
            {words === false ? null : <span className={label}>Devolver</span>}
          </>
        ) : (
          <>
            <svg
              className="w-3.5 h-3.5"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
              strokeWidth={2}
              aria-hidden
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M13 10V3L4 14h7v7l9-11h-7z"
              />
            </svg>
            <span className={label}>{wide ? 'Tomar el control' : 'Tomar'}</span>
          </>
        )}
      </button>
      {error ? (
        <p className={`${wide ? '-order-1' : 'absolute right-0 top-full z-10 mt-1 w-56'} rounded border border-status-danger bg-status-danger-soft px-2 py-1 text-xs text-status-danger`} role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
