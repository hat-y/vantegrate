"use client";

// AssistantChatTestRealModal — chat-test modal that runs a single message
// through the production gateway (POST /:id/chat-test-real) using the
// PUBLISHED config for the bot. Distinct from AssistantChatTestModal which
// uses the model-direct path. This is the "smoke test against the real
// pipeline" surface: persistence, batching, gateway, n8n — the same path the
// end user hits.
//
// UI surface shows the synthetic sessionId with the `arc-test-` prefix and
// the `usedConfig: 'published'` flag so the operator can correlate against
// the chat_messages / console_messages tables.

import { useCallback, useEffect, useState } from "react";
import Modal from "@/core/components/ui/Modal";
import type { AssistantChatTestRealResponse } from "@/core/types/assistantRuntime";
import { chatTestRealAssistantRuntimeConfigAction } from "@/core/modules/assistant/lib/assistantRuntimeActions";
import { buildRepresentativeSession } from "./assistantRuntimeHelpers";
import { userMessage } from "@/core/lib/errors/userError";

type ChatState =
  | { kind: "idle" }
  | { kind: "sending" }
  | { kind: "reply"; value: AssistantChatTestRealResponse }
  | { kind: "error"; message: string; code?: string };

export interface AssistantChatTestRealModalProps {
  open: boolean;
  configId: string | null;
  onClose: () => void;
}

export default function AssistantChatTestRealModal({
  open,
  configId,
  onClose,
}: AssistantChatTestRealModalProps): React.ReactElement {
  const [message, setMessage] = useState<string>("");
  const [state, setState] = useState<ChatState>({ kind: "idle" });

  useEffect(() => {
    if (!open) return undefined;
    return () => {
      setMessage("");
      setState({ kind: "idle" });
    };
  }, [open]);

  const handleSubmit = useCallback(async () => {
    if (!configId) return;
    const trimmed = message.trim();
    if (!trimmed) return;
    setState({ kind: "sending" });
    try {
      const result = await chatTestRealAssistantRuntimeConfigAction({
        id: configId,
        message: trimmed,
        session: buildRepresentativeSession(),
      });
      if (result.ok) {
        setState({ kind: "reply", value: result.value });
      } else {
        setState({ kind: "error", message: result.error, code: result.code });
      }
    } catch (err) {
      setState({
        kind: "error",
        message: userMessage(err, "No se pudo probar el agente. Intentá de nuevo."),
      });
    }
  }, [configId, message]);

  const canSubmit =
    configId !== null && message.trim().length > 0 && state.kind !== "sending";

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Probar el agente en el flujo real"
      description="Probá el agente con el flujo real de conversación, tal como lo vería un cliente."
      size="md"
    >
      <div className="space-y-3">
        <p className="text-xs text-text-muted">
          Esta prueba usa la versión <strong>publicada</strong> del bot y la
          pasa por el gateway real (n8n). La conversación se persiste en
          <code className="px-1 py-0.5 rounded bg-surface-alt mx-1">
            chat_messages
          </code>
          y
          <code className="px-1 py-0.5 rounded bg-surface-alt mx-1">
            console_messages
          </code>
          con un sessionId que empieza en
          <code className="px-1 py-0.5 rounded bg-surface-alt mx-1">
            arc-test-
          </code>
          para que la puedas filtrar.
        </p>
        <label className="block">
          <span className="text-xs font-semibold text-text-main">Mensaje</span>
          <textarea
            value={message}
            onChange={(event) => setMessage(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                event.preventDefault();
                void handleSubmit();
              }
            }}
            rows={3}
            placeholder="Escribí un mensaje para probar el agente en producción…"
            className="mt-1 w-full text-sm rounded-lg border border-border-subtle bg-surface-alt p-3 text-text-main placeholder:text-text-muted focus:outline-none focus:ring-2 focus:ring-primary focus:border-primary resize-y"
          />
        </label>
        <div className="flex items-center justify-end">
          <button
            type="submit"
            disabled={!canSubmit}
            aria-busy={state.kind === "sending"}
            onClick={() => {
              void handleSubmit();
            }}
            className="px-3 py-1.5 text-xs font-semibold rounded-lg bg-primary text-white hover:opacity-90 disabled:opacity-40 disabled:cursor-not-allowed transition-opacity"
          >
            {state.kind === "sending" ? "Enviando…" : "Enviar al flujo real"}
          </button>
        </div>

        {state.kind === "error" ? (
          <div
            role="alert"
            className="bg-status-danger/10 border border-status-danger/40 rounded-xl p-4 text-sm text-status-danger"
          >
            <p>{state.message}</p>
            {state.code === "CONFIG_NOT_PUBLISHED" ? (
              <p className="mt-2 text-xs">
                El bot no tiene una versión publicada todavía. Publicá un draft
                antes de probar el flujo real.
              </p>
            ) : null}
          </div>
        ) : null}

        {state.kind === "reply" ? (
          <div className="rounded-xl border border-border-subtle bg-surface-alt p-4 space-y-2">
            <p className="text-xs uppercase tracking-wide text-text-muted">
              Respuesta
            </p>
            <p className="text-sm text-text-main whitespace-pre-wrap">
              {state.value.responseText}
            </p>
            <div className="text-[11px] text-text-muted space-y-1">
              <p>
                <span className="font-semibold">usedConfig:</span>{" "}
                <span className="font-mono">{state.value.usedConfig}</span>
              </p>
              <p>
                <span className="font-semibold">sessionId:</span>{" "}
                <span className="font-mono break-all">
                  {state.value.sessionId}
                </span>
              </p>
              {state.value.model ? (
                <p>
                  <span className="font-semibold">Modelo:</span>{" "}
                  <span className="font-mono">{state.value.model}</span>
                </p>
              ) : null}
            </div>
          </div>
        ) : null}
      </div>
    </Modal>
  );
}
