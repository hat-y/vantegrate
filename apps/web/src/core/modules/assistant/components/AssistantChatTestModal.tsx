'use client';

// AssistantChatTestModal — chat-test modal that runs a single message through
// the backend's default model (no model picker). State machine is local; the
// parent only owns open/close + the target config id.

import { useCallback, useEffect, useState } from 'react';
import Modal from '@/core/components/ui/Modal';
import type { AssistantChatTestResponse } from '@/core/types/assistantRuntime';
import { chatTestAssistantRuntimeConfigAction } from '@/core/modules/assistant/lib/assistantRuntimeActions';
import { buildRepresentativeSession } from './assistantRuntimeHelpers';
import { userMessage } from '@/core/lib/errors/userError';

type ChatState =
  | { kind: 'idle' }
  | { kind: 'sending' }
  | { kind: 'reply'; value: AssistantChatTestResponse }
  | { kind: 'error'; message: string; code?: string };

export interface AssistantChatTestModalProps {
  open: boolean;
  configId: string | null;
  onClose: () => void;
}

export default function AssistantChatTestModal({
  open,
  configId,
  onClose,
}: AssistantChatTestModalProps): React.ReactElement {
  const [message, setMessage] = useState<string>('');
  const [state, setState] = useState<ChatState>({ kind: 'idle' });

  // Reset transient state on the open→closed transition; effect cleanup is
  // the only place we can do this without firing on the initial mount.
  useEffect(() => {
    if (!open) return undefined;
    return () => {
      setMessage('');
      setState({ kind: 'idle' });
    };
  }, [open]);

  const handleSubmit = useCallback(async () => {
    if (!configId) return;
    const trimmed = message.trim();
    if (!trimmed) return;
    setState({ kind: 'sending' });
    try {
      const result = await chatTestAssistantRuntimeConfigAction({
        id: configId,
        message: trimmed,
        session: buildRepresentativeSession(),
      });
      if (result.ok) {
        setState({ kind: 'reply', value: result.value });
      } else {
        setState({ kind: 'error', message: result.error, code: result.code });
      }
    } catch (err) {
      setState({
        kind: 'error',
        message: userMessage(err, 'No se pudo probar el agente. Intentá de nuevo.'),
      });
    }
  }, [configId, message]);

  const canSubmit =
    configId !== null && message.trim().length > 0 && state.kind !== 'sending';

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Probar el agente en chat"
      description="Conversá con el agente usando la configuración actual para ver cómo responde."
      size="md"
    >
      <div className="space-y-3">
        <p className="text-xs text-text-muted">
          El agente usa el modelo por defecto del backend. Esta prueba es local: no afecta la versión publicada.
        </p>
        <label className="block">
          <span className="text-xs font-semibold text-text-main">Mensaje</span>
          <textarea
            value={message}
            onChange={(event) => setMessage(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
                event.preventDefault();
                void handleSubmit();
              }
            }}
            rows={3}
            placeholder="Escribí un mensaje para probar el agente…"
            className="mt-1 w-full text-sm rounded-lg border border-border-subtle bg-surface-alt p-3 text-text-main placeholder:text-text-muted focus:outline-none focus:ring-2 focus:ring-primary focus:border-primary resize-y"
          />
        </label>
        <div className="flex items-center justify-end">
          <button
            type="submit"
            disabled={!canSubmit}
            aria-busy={state.kind === 'sending'}
            onClick={() => {
              void handleSubmit();
            }}
            className="px-3 py-1.5 text-xs font-semibold rounded-lg bg-primary text-white hover:opacity-90 disabled:opacity-40 disabled:cursor-not-allowed transition-opacity"
          >
            {state.kind === 'sending' ? 'Enviando…' : 'Enviar'}
          </button>
        </div>

        {state.kind === 'error' ? (
          <div
            role="alert"
            className="bg-status-danger/10 border border-status-danger/40 rounded-xl p-4 text-sm text-status-danger"
          >
            <p>{state.message}</p>
          </div>
        ) : null}

        {state.kind === 'reply' ? (
          <div className="rounded-xl border border-border-subtle bg-surface-alt p-4 space-y-2">
            <p className="text-xs uppercase tracking-wide text-text-muted">Respuesta</p>
            <p className="text-sm text-text-main whitespace-pre-wrap">{state.value.responseText}</p>
            {state.value.model ? (
              <p className="text-[11px] text-text-muted">
                Modelo: <span className="font-mono">{state.value.model}</span>
              </p>
            ) : null}
          </div>
        ) : null}
      </div>
    </Modal>
  );
}
