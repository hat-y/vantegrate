'use client';

/**
 * ChatAssignPanel — "Asignar" popover of the thread header. Lists the chat
 * operators (`GET /api/chat/operators`, with "Asignarme" from `currentUserId`) and calls the T61 assign route; the header
 * reflects the conversation the backend answers. "Sin asignar" clears it.
 */

import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { ChatConversationDto } from '@vantegrate/api-types';
import { Avatar } from '@/core/components/ui/Avatar';
import { assignErrorMessage, operatorsErrorMessage } from '@/core/modules/chat/lib/chatMessages';
import { useAssignMutation, useOperatorsQuery } from '@/core/modules/chat/lib/chatConsoleQueries';

export interface ChatAssignPanelProps {
  conversationId: string;
  assignedUserId: string | null;
  onAssigned: (conversation: ChatConversationDto) => void;
  onClose: () => void;
}

export default function ChatAssignPanel({
  conversationId,
  assignedUserId,
  onAssigned,
  onClose,
}: ChatAssignPanelProps) {
  const operators = useOperatorsQuery(true);
  const [error, setError] = useState<string | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const assign = useAssignMutation(conversationId, (conversation) => {
    onAssigned(conversation);
    onClose();
  });

  useEffect(() => {
    panelRef.current?.querySelector<HTMLElement>('button')?.focus();
  }, [operators.isSuccess]);

  useEffect(() => {
    function onPointerDown(event: PointerEvent) {
      const target = event.target;
      if (!(target instanceof Node) || panelRef.current?.contains(target)) return;
      const anchor = panelRef.current?.parentElement;
      if (anchor?.contains(target)) return;
      onClose();
    }
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [onClose]);

  function move(e: KeyboardEvent<HTMLUListElement>) {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const buttons = Array.from(e.currentTarget.querySelectorAll('button'));
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const next = e.key === 'ArrowDown' ? buttons[index + 1] : buttons[index - 1];
    next?.focus();
    e.preventDefault();
  }

  function choose(userId: string | null) {
    setError(null);
    assign.mutate(userId, { onError: (err) => setError(assignErrorMessage(err)) });
  }

  const item =
    'flex h-8 w-full items-center gap-2 rounded px-2 text-left text-sm hover:bg-surface-alt disabled:opacity-60';

  const listed = Array.isArray(operators.data?.operators) ? operators.data.operators : [];
  const me = listed.find((u) => u.id === operators.data?.currentUserId);
  const others = listed.filter((u) => u.id !== operators.data?.currentUserId);

  return (
    <div
      ref={panelRef}
      role="dialog"
      aria-label="Asignar conversación"
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          onClose();
        }
      }}
      className="absolute right-0 top-full z-50 mt-1 w-64 rounded-lg border border-border-subtle bg-surface p-1 shadow-modal"
    >
      <p className="px-2 py-1 text-xs font-medium tracking-wide text-text-muted">Asignar a</p>
      {operators.isPending ? (
        <p role="status" className="px-2 py-2 text-xs text-text-muted">
          Cargando operadores…
        </p>
      ) : operators.isError ? (
        <div className="px-2 py-2 text-xs text-status-danger">
          <p role="alert">{operatorsErrorMessage(operators.error)}</p>
          <button type="button" className="font-semibold underline" onClick={() => void operators.refetch()}>
            Reintentar
          </button>
        </div>
      ) : !operators.data || !Array.isArray(operators.data.operators) ? (
        <p role="alert" className="px-2 py-2 text-xs text-status-danger">
          No se pudo cargar la lista de operadores.
        </p>
      ) : (
        <ul className="max-h-64 overflow-auto" onKeyDown={move}>
          {assignedUserId ? (
            <li>
              <button type="button" className={item} disabled={assign.isPending} onClick={() => choose(null)}>
                Sin asignar
              </button>
            </li>
          ) : null}
          {operators.data.currentUserId && operators.data.currentUserId !== assignedUserId ? (
            <li>
              <button
                type="button"
                aria-label="Asignarme"
                className={item}
                disabled={assign.isPending}
                onClick={() => choose(operators.data.currentUserId)}
              >
                {me ? <Avatar name={me.name} email={me.email} photoUrl={me.photoUrl} size="xs" /> : null}
                <span className="min-w-0 flex-1 truncate">Asignarme</span>
                {me?.name ? <span className="truncate text-xs font-normal text-text-muted">{me.name}</span> : null}
              </button>
            </li>
          ) : null}
          {others.map((u) => (
              <li key={u.id}>
                <button
                  type="button"
                  className={`${item} ${u.id === assignedUserId ? 'bg-primary-soft font-semibold' : ''}`}
                  aria-current={u.id === assignedUserId ? 'true' : undefined}
                  disabled={assign.isPending}
                  onClick={() => choose(u.id)}
                >
                  <Avatar name={u.name} email={u.email} photoUrl={u.photoUrl} size="xs" />
                  <span className="min-w-0 truncate">{u.name}</span>
                </button>
              </li>
            ))}
        </ul>
      )}
      {error ? (
        <p role="alert" className="px-2 py-1 text-xs text-status-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}
