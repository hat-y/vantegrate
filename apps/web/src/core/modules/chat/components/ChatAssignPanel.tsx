'use client';

/**
 * ChatAssignPanel — modal to hand a conversation to someone in this company.
 * The list is `GET /api/chat/operators` (people who can send or take control).
 * "Asignarme" uses `currentUserId`. "Sin asignar" clears it. The header tag
 * updates before the POST and reverts if the backend refuses.
 */

import { useState } from 'react';
import type { ChatConversationDto } from '@vantegrate/api-types';
import Modal from '@/core/components/ui/Modal';
import { assignErrorMessage, operatorsErrorMessage } from '@/core/modules/chat/lib/chatMessages';
import { useAssignMutation, useOperatorsQuery } from '@/core/modules/chat/lib/chatConsoleQueries';

export interface ChatAssignPanelProps {
  conversationId: string;
  assignedUserId: string | null;
  assignedUserName: string | null;
  onPreview: (next: { id: string | null; name: string | null }) => void;
  onAssigned: (conversation: ChatConversationDto) => void;
  onClose: () => void;
}

export default function ChatAssignPanel({
  conversationId,
  assignedUserId,
  assignedUserName,
  onPreview,
  onAssigned,
  onClose,
}: ChatAssignPanelProps) {
  const operators = useOperatorsQuery(true);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const assign = useAssignMutation(conversationId, (conversation) => {
    onAssigned(conversation);
    onClose();
  });

  function choose(userId: string | null, name: string | null) {
    setError(null);
    const previous = { id: assignedUserId, name: assignedUserName };
    onPreview({ id: userId, name });
    assign.mutate(userId, {
      onError: (err) => {
        onPreview(previous);
        setError(assignErrorMessage(err));
      },
    });
  }

  const q = query.trim().toLowerCase();
  const people =
    operators.data?.operators.filter((u) => !q || u.name.toLowerCase().includes(q)) ?? [];
  const item =
    'flex h-9 w-full items-center gap-2 rounded px-2 text-left text-sm hover:bg-surface-alt disabled:opacity-60';

  return (
    <Modal
      open
      onClose={onClose}
      title="Asignar conversación"
      description="Elegí a quién de esta empresa pasa la conversación."
      size="sm"
    >
      <label className="mb-3 block">
        <span className="sr-only">Buscar persona</span>
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          type="search"
          placeholder="Buscar persona"
          aria-label="Buscar persona"
          className="h-9 w-full rounded-lg border border-border-subtle bg-surface px-3 text-sm text-text-main outline-none placeholder:text-text-placeholder focus:border-primary focus:ring-1 focus:ring-primary"
        />
      </label>
      {operators.isPending ? (
        <p role="status" className="px-2 py-2 text-sm text-text-muted">
          Cargando operadores…
        </p>
      ) : operators.isError ? (
        <p role="alert" className="px-2 py-2 text-sm text-status-danger">
          {operatorsErrorMessage(operators.error)}
        </p>
      ) : (
        <ul className="flex flex-col gap-0.5">
          {assignedUserId ? (
            <li>
              <button type="button" className={item} disabled={assign.isPending} onClick={() => choose(null, null)}>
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
                onClick={() => {
                  const me = operators.data.operators.find((u) => u.id === operators.data.currentUserId);
                  choose(operators.data.currentUserId, me?.name ?? null);
                }}
              >
                Asignarme
              </button>
            </li>
          ) : null}
          {people.map((u) => (
            <li key={u.id}>
              <button
                type="button"
                className={`${item} ${u.id === assignedUserId ? 'bg-primary-soft font-semibold' : ''}`}
                aria-current={u.id === assignedUserId ? 'true' : undefined}
                disabled={assign.isPending}
                onClick={() => choose(u.id, u.name)}
              >
                {u.name}
              </button>
            </li>
          ))}
          {people.length === 0 ? (
            <li className="px-2 py-3 text-sm text-text-muted">Nadie coincide con esa búsqueda.</li>
          ) : null}
        </ul>
      )}
      {error ? (
        <p role="alert" className="px-2 py-1 text-sm text-status-danger">
          {error}
        </p>
      ) : null}
    </Modal>
  );
}
