'use client';

/**
 * Contactos bloqueados — the inbox list the thread's Bloquear writes to.
 * Opening it loads GET /api/chat/blocked. Desbloquear needs the send tool.
 */

import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Ban } from 'lucide-react';
import Modal from '@/core/components/ui/Modal';
import { useEffectivePermissions } from '@/core/auth/useEffectivePermissions';
import { CHAT_TOOL, canUseChatTool } from '@/core/modules/chat/lib/chatToolGate';
import { listBlockedContacts, unblockBlockedContact } from '@/core/modules/chat/lib/chatApi';
import { blockErrorMessage } from '@/core/modules/chat/lib/chatMessages';

export default function ChatBlockedContacts({ phone }: { phone: boolean }) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pendingId, setPendingId] = useState<string | null>(null);
  const queryClient = useQueryClient();
  const canSend = canUseChatTool(useEffectivePermissions(), CHAT_TOOL.send);
  const list = useQuery({
    queryKey: ['chat-console', 'blocked'],
    queryFn: listBlockedContacts,
    enabled: open,
  });

  async function unblock(blockId: string) {
    setError(null);
    setPendingId(blockId);
    try {
      await unblockBlockedContact(blockId);
      await queryClient.invalidateQueries({ queryKey: ['chat-console', 'blocked'] });
      await queryClient.invalidateQueries({ queryKey: ['chat-console', 'block'] });
    } catch (err) {
      setError(blockErrorMessage(err));
    } finally {
      setPendingId(null);
    }
  }

  return (
    <>
      <button
        type="button"
        title="Contactos bloqueados"
        aria-label="Contactos bloqueados"
        onClick={() => {
          setError(null);
          setOpen(true);
        }}
        className={`inline-flex items-center justify-center rounded-lg border border-border-strong text-text-muted hover:bg-surface-alt ${
          phone ? 'h-11 w-11' : 'h-8 w-8'
        }`}
      >
        <Ban className="h-4 w-4" aria-hidden />
      </button>
      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title="Contactos bloqueados"
        description="No entran mensajes de estos contactos y nadie les responde hasta desbloquearlos."
        size="sm"
      >
        {list.isPending ? (
          <p className="text-sm text-text-muted">Cargando…</p>
        ) : list.isError ? (
          <p role="alert" className="text-sm text-status-danger">
            No se pudieron cargar los contactos bloqueados.{' '}
            <button type="button" className="font-semibold underline" onClick={() => void list.refetch()}>
              Reintentar
            </button>
          </p>
        ) : (list.data?.contacts.length ?? 0) === 0 ? (
          <p className="text-sm text-text-muted">No hay contactos bloqueados.</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {list.data?.contacts.map((contact) => (
              <li key={contact.id} className="flex items-center gap-2">
                <span className="min-w-0 flex-1 truncate text-sm">
                  <span className="font-medium">{contact.displayName ?? contact.sessionKey}</span>
                  <span className="text-text-muted"> · {contact.channel}</span>
                </span>
                {canSend ? (
                  <button
                    type="button"
                    disabled={pendingId === contact.id}
                    aria-label={`Desbloquear a ${contact.displayName ?? contact.sessionKey}`}
                    onClick={() => void unblock(contact.id)}
                    className="h-8 shrink-0 rounded-lg border border-border-strong px-2 text-sm hover:bg-surface-alt disabled:opacity-60"
                  >
                    Desbloquear
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        )}
        {error ? (
          <p role="alert" className="mt-2 text-xs text-status-danger">
            {error}
          </p>
        ) : null}
      </Modal>
    </>
  );
}
