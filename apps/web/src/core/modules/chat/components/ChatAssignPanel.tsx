'use client';

/**
 * ChatAssignPanel — "Asignar" popover of the thread header. Lists the chat
 * operators (`GET /api/chat/operators`, with "Asignarme" from `currentUserId`) and calls the T61 assign route; the header
 * reflects the conversation the backend answers. "Sin asignar" clears it.
 */

import { useEffect, useRef, useState } from 'react';
import type { ChatConversationDto } from '@vantegrate/api-types';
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

  function choose(userId: string | null) {
    setError(null);
    assign.mutate(userId, { onError: (err) => setError(assignErrorMessage(err)) });
  }

  const item =
    'flex h-8 w-full items-center gap-2 rounded px-2 text-left text-sm hover:bg-surface-alt disabled:opacity-60';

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
      className="absolute right-2 top-full z-50 mt-1 w-64 rounded-lg border border-border-subtle bg-surface p-1 shadow-modal"
    >
      <p className="px-2 py-1 text-xs font-medium tracking-wide text-text-muted">Asignar a</p>
      {operators.isPending ? (
        <p role="status" className="px-2 py-2 text-xs text-text-muted">
          Cargando operadores…
        </p>
      ) : operators.isError ? (
        <p role="alert" className="px-2 py-2 text-xs text-status-danger">
          {operatorsErrorMessage(operators.error)}
        </p>
      ) : (
        <ul className="max-h-64 overflow-auto">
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
                className={item}
                disabled={assign.isPending}
                onClick={() => choose(operators.data.currentUserId)}
              >
                Asignarme
              </button>
            </li>
          ) : null}
          {operators.data.operators.map((u) => (
              <li key={u.id}>
                <button
                  type="button"
                  className={`${item} ${u.id === assignedUserId ? 'bg-primary-soft font-semibold' : ''}`}
                  aria-current={u.id === assignedUserId ? 'true' : undefined}
                  disabled={assign.isPending}
                  onClick={() => choose(u.id)}
                >
                  {u.name}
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
