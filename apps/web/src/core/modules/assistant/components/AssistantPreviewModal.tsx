'use client';

// AssistantPreviewModal — modal that renders the system prompt through the
// backend's render engine. Receives its own state + lifecycle; the parent
// owns open/close. Backend errors are surfaced with the typed code.

import Modal from '@/core/components/ui/Modal';
import { setupBtn } from '@/core/setup/components/ui/controls';
import type { AssistantPreviewResponse } from '@/core/types/assistantRuntime';

export type AssistantPreviewModalState =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'ready'; value: AssistantPreviewResponse }
  | { kind: 'error'; message: string; code?: string };

export interface AssistantPreviewModalProps {
  open: boolean;
  state: AssistantPreviewModalState;
  onClose: () => void;
}

export default function AssistantPreviewModal({
  open,
  state,
  onClose,
}: AssistantPreviewModalProps): React.ReactElement {
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Vista previa"
      description="Todo lo que recibe el asistente con la configuración actual."
      size="lg"
      mobileSheet
      footer={
        <div className="flex justify-end">
          <button type="button" className={`${setupBtn} max-sm:flex-1`} onClick={onClose}>
            Listo
          </button>
        </div>
      }
    >
      {state.kind === 'loading' ? (
        <p className="text-sm text-text-muted">Generando vista previa…</p>
      ) : null}
      {state.kind === 'error' ? (
        <div
          role="alert"
          className="bg-status-danger/10 border border-status-danger/40 rounded-xl p-4 text-sm text-status-danger"
        >
          <p>{state.message}</p>
        </div>
      ) : null}
      {state.kind === 'ready' ? (
        <div className="space-y-3">
          <p className="max-w-[56ch] text-sm text-text-muted">
            Instrucciones, personalidad y reglas de seguridad.
          </p>
          <pre className="max-h-[60vh] overflow-auto whitespace-pre-wrap rounded-lg border border-border-subtle bg-surface-alt p-3 text-sm font-mono text-text-main">
            {state.value.renderedPrompt}
          </pre>
          {state.value.unrenderedPlaceholders.length > 0 ? (
            <div className="bg-status-warning/10 border border-status-warning/40 rounded-xl p-3 text-xs text-status-warning">
              <p className="font-semibold">Datos sin completar</p>
              <ul className="mt-1 list-disc pl-5">
                {state.value.unrenderedPlaceholders.map((placeholder) => (
                  <li key={placeholder}>
                    <code>{placeholder}</code>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          <p className="text-xs text-text-muted">
            {state.value.charCount.toLocaleString('es-AR')} caracteres ·
            plantilla v{state.value.versionOfTemplate}
          </p>
        </div>
      ) : null}
    </Modal>
  );
}
