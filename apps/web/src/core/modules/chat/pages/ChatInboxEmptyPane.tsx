/**
 * Chat inbox empty pane — right side when no conversation is open.
 */

import EmptyState from '@/core/components/ui/EmptyState';
import RetryButton from '@/core/modules/chat/components/RetryButton';
import { userMessage } from '@/core/lib/errors/userError';

export default function ChatInboxEmptyPane({
  conversationCount = 0,
  error = null,
}: {
  conversationCount?: number;
  error?: string | null;
}) {
  const hasChats = conversationCount > 0;

  if (error) {
    return (
      <section className="flex-grow bg-surface rounded-2xl border border-border-subtle shadow-card flex items-center justify-center p-8">
        <div role="alert" className="text-center">
          <p className="text-sm text-status-danger">
            {userMessage(error, 'No se pudieron cargar las conversaciones.')}
          </p>
          <RetryButton />
        </div>
      </section>
    );
  }

  return (
    <section className="flex-grow bg-surface rounded-2xl border border-border-subtle shadow-card flex items-center justify-center p-8 relative overflow-hidden">
      <EmptyState
        title={
          hasChats
            ? 'Elegí una conversación'
            : 'Aún no hay conversaciones activas'
        }
        description={
          hasChats
            ? 'Abrí un chat del listado para leer y responder.'
            : 'Esperando entrada de WhatsApp, Instagram, TikTok, Web o correo. Las conversaciones nuevas aparecen solas en el listado.'
        }
        icon={
          <div className="w-14 h-14 rounded-full bg-surface-alt flex items-center justify-center border border-border-subtle">
            <svg
              className="w-6 h-6 text-primary"
              fill="currentColor"
              viewBox="0 0 24 24"
            >
              <path d="M20 2H4c-1.1 0-2 .9-2 2v18l4-4h14c1.1 0 2-.9 2-2V4c0-1.1-.9-2-2-2z" />
            </svg>
          </div>
        }
      />
    </section>
  );
}
