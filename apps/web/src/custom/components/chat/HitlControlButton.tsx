'use client';

/**
 * HITL take/return control — lives in the thread header (top-right).
 */

import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import type { ChatConversationDto } from '@vantegrate/api-types';
import { useEffectivePermissions } from '@/core/auth/useEffectivePermissions';
import { useChatConsoleChrome } from './ChatConsoleChrome';
import {
  interventionWindowErrorMessage,
  isLiveForIntervention,
  WINDOW_EXPIRED_COPY,
} from '@/custom/lib/chatInterventionWindow';

function canGrant(permissions: ReadonlySet<string>, key: string): boolean {
  if (permissions.size === 0) return true;
  return permissions.has(key);
}

export interface HitlControlButtonProps {
  conversationId: string;
  isHumanInTheLoop: boolean;
  lastMessageDate: string | null;
  onHitlChange?: (next: boolean) => void;
  /**
   * The conversation the backend answered after take/return (T61, S37: taking
   * assigns it to the actor). The UI only reflects it.
   */
  onConversation?: (conversation: ChatConversationDto) => void;
}

export default function HitlControlButton({
  conversationId,
  isHumanInTheLoop: initialHitl,
  lastMessageDate,
  onHitlChange,
  onConversation,
}: HitlControlButtonProps) {
  const router = useRouter();
  const { breakpoint } = useChatConsoleChrome();
  const touch = breakpoint === 'phone';
  const { permissions, loading: permsLoading } = useEffectivePermissions();
  const [hitl, setHitl] = useState(initialHitl);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlightRef = useRef(false);

  const [prevInitial, setPrevInitial] = useState(initialHitl);
  if (prevInitial !== initialHitl && !pending) {
    setPrevInitial(initialHitl);
    setHitl(initialHitl);
  }

  const canTakeControl = canGrant(permissions, 'chat:take_control');
  const canReturnControl = canGrant(permissions, 'chat:return_control');
  const canToggle = hitl ? canReturnControl : canTakeControl;
  if (!permsLoading && !canToggle) return null;

  const isLive = isLiveForIntervention(lastMessageDate);
  const takeBlockedByWindow = !hitl && !isLive;
  const disabled =
    pending || permsLoading || !canToggle || takeBlockedByWindow;

  const title = pending
    ? 'Cambiando…'
    : hitl
      ? 'Devolver el control al bot'
      : takeBlockedByWindow
        ? WINDOW_EXPIRED_COPY
        : 'Tomar el control de la conversación';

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
    setError(null);

    try {
      const res = await fetch(`/api/chat/hitl/${conversationId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ isHumanInTheLoop: next }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as {
          error?: string;
        };
        if (res.status === 403) {
          throw new Error(
            next
              ? 'No tenés permiso para tomar el control.'
              : 'No tenés permiso para devolver el control.',
          );
        }
        const windowMsg = interventionWindowErrorMessage(data.error);
        if (windowMsg) throw new Error(windowMsg);
        throw new Error(data.error || `Error ${res.status}`);
      }
      const answered = (await res.json().catch(() => null)) as ChatConversationDto | null;
      if (answered && typeof answered.id === 'string') onConversation?.(answered);
      router.refresh();
    } catch (err: unknown) {
      setHitl(!next);
      onHitlChange?.(!next);
      const message =
        err instanceof Error &&
        (err.message.startsWith('No tenés') ||
          err.message === WINDOW_EXPIRED_COPY)
          ? err.message
          : 'No se pudo procesar la solicitud. Por favor, intenta nuevamente.';
      setError(message);
    } finally {
      setPending(false);
      inFlightRef.current = false;
    }
  }

  return (
    <div className="relative">
      <button
        type="button"
        onClick={toggle}
        disabled={disabled}
        title={title}
        aria-label={hitl ? 'Devolver' : 'Tomar'}
        aria-disabled={disabled}
        className={`${touch ? 'h-11 px-3.5 text-sm' : 'h-8 px-3 text-xs'} rounded-lg border font-semibold transition inline-flex items-center justify-center gap-2 ${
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
            <span className="@max-[560px]:hidden">Cambiando…</span>
          </>
        ) : hitl ? (
          <>
            <span className="relative flex h-2 w-2" aria-hidden>
              <span className="absolute inline-flex h-full w-full rounded-full bg-primary opacity-75 animate-ping" />
              <span className="relative inline-flex rounded-full h-2 w-2 bg-primary" />
            </span>
            <span className="@max-[560px]:hidden">Devolver</span>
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
            <span className="@max-[560px]:hidden">Tomar</span>
          </>
        )}
      </button>
      {error ? (
        <p className="absolute right-0 top-full z-10 mt-1 w-56 rounded border border-status-danger bg-status-danger-soft px-2 py-1 text-xs text-status-danger" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
