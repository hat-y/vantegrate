'use client';

/**
 * ConversationRating — 1–5 stars in the thread header.
 * Always visible on every chat. Requires tool.chat-console-send:execute,
 * fail-closed (loading, /me error or empty set is not a grant).
 */

import React, { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useEffectivePermissions } from '@/core/auth/useEffectivePermissions';
import { CHAT_TOOL, canUseChatTool } from '@/core/modules/chat/lib/chatToolGate';

interface ConversationRatingProps {
  conversationId: string;
  initialRating: number | null;
  /** Align under contact name (thread) or previous end/center uses. */
  align?: 'end' | 'center' | 'start';
}

function StarIcon({ filled }: { filled: boolean }) {
  return (
    <svg
      className={`w-4 h-4 ${filled ? 'text-secondary' : 'text-border-subtle'}`}
      fill="currentColor"
      viewBox="0 0 24 24"
      aria-hidden
    >
      <path d="M12 17.27L18.18 21l-1.64-7.03L22 9.24l-7.19-.61L12 2 9.19 8.63 2 9.24l5.46 4.73L5.82 21z" />
    </svg>
  );
}

export default function ConversationRating({
  conversationId,
  initialRating,
  align = 'end',
}: ConversationRatingProps) {
  const router = useRouter();
  const perms = useEffectivePermissions();
  const permsLoading = perms.loading;
  const [rating, setRating] = useState<number | null>(initialRating);
  const [hover, setHover] = useState<number | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [prevInitial, setPrevInitial] = useState(initialRating);
  if (prevInitial !== initialRating) {
    setPrevInitial(initialRating);
    setRating(initialRating);
  }

  const canRate = canUseChatTool(perms, CHAT_TOOL.send);
  const display = hover ?? rating ?? 0;
  const label =
    rating != null
      ? `Calificación ${rating} de 5`
      : 'Sin calificación';

  async function rate(value: number) {
    if (!canRate || pending || permsLoading) return;
    setPending(true);
    setError(null);
    const previous = rating;
    setRating(value);
    try {
      const res = await fetch(`/api/chat/rating/${conversationId}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rating: value }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { message?: string; error?: string };
        if (res.status === 403) {
          throw new Error('No tenés permiso para calificar.');
        }
        throw new Error((data.message ?? data.error) || `Error ${res.status}`);
      }
      router.refresh();
    } catch (err) {
      setRating(previous);
      setError(
        err instanceof Error ? err.message : 'No se pudo guardar la calificación.',
      );
    } finally {
      setPending(false);
    }
  }

  return (
    <div
      className={`flex flex-col gap-0.5 ${
        align === 'center'
          ? 'items-center'
          : align === 'start'
            ? 'items-start'
            : 'items-end'
      }`}
    >
      <div
        className="flex items-center gap-0.5"
        role="group"
        aria-label={label}
        onMouseLeave={() => setHover(null)}
      >
        {[1, 2, 3, 4, 5].map((n) => (
          <button
            key={n}
            type="button"
            disabled={!canRate || pending || permsLoading}
            title={
              !canRate
                ? 'Sin permiso para calificar'
                : `Calificar ${n} de 5`
            }
            aria-label={`Calificar ${n} de 5`}
            aria-pressed={rating === n}
            onMouseEnter={() => {
              if (canRate) setHover(n);
            }}
            onClick={() => void rate(n)}
            className="p-0.5 rounded disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
          >
            <StarIcon filled={n <= display} />
          </button>
        ))}
      </div>
      {error && (
        <p
          className={`text-[10px] text-red-600 max-w-[140px] ${
            align === 'center'
              ? 'text-center'
              : align === 'start'
                ? 'text-left'
                : 'text-right'
          }`}
          role="alert"
        >
          {error}
        </p>
      )}
    </div>
  );
}
