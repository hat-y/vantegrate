'use client';

// AssistantPreviewModal — modal that renders the system prompt through the
// backend's render engine. Receives its own state + lifecycle; the parent
// owns open/close. Backend errors are surfaced with the typed code.

import Modal from '@/core/components/ui/Modal';
import type { AssistantPreviewResponse } from '@/custom/types/assistantRuntime';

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
      title="Vista previa del prompt"
      description="Revisá el prompt completo que recibirá el agente con la configuración actual."
      size="lg"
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
          {state.code ? (
            <p className="mt-1 text-xs">
              Código: <span className="font-mono">{state.code}</span>
            </p>
          ) : null}
        </div>
      ) : null}
      {state.kind === 'ready' ? (
        <div className="space-y-3">
          <p className="text-sm text-text-muted max-w-prose">
            Así queda el system prompt que recibe el modelo: plantilla,
            personalidad y reglas innegociables.
          </p>
          <pre className="max-h-[60vh] overflow-auto whitespace-pre-wrap rounded-lg border border-border-subtle bg-surface-alt p-3 text-sm font-mono text-text-main">
            {state.value.renderedPrompt}
          </pre>
          {state.value.unrenderedPlaceholders.length > 0 ? (
            <div className="bg-status-warning/10 border border-status-warning/40 rounded-xl p-3 text-xs text-status-warning">
              <p className="font-semibold">Placeholders sin resolver</p>
              <ul className="mt-1 list-disc pl-5">
                {state.value.unrenderedPlaceholders.map((placeholder) => (
                  <li key={placeholder}>
                    <code>{placeholder}</code>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          <p className="text-[11px] text-text-muted">
            {state.value.charCount.toLocaleString('es-AR')} caracteres ·
            plantilla v{state.value.versionOfTemplate}
          </p>
        </div>
      ) : null}
    </Modal>
  );
}
