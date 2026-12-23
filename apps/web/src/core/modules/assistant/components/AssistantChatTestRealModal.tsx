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
import { setupBtn, setupBtnPrimary } from "@/core/setup/components/ui/controls";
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
      description={<span className="block max-w-[56ch]">Tal como lo vería un cliente.</span>}
      size="md"
      mobileSheet
      footer={
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className={`${setupBtn} max-sm:flex-1`} onClick={onClose}>
            Cancelar
          </button>
          <button
            type="submit"
            disabled={!canSubmit}
            aria-busy={state.kind === "sending"}
            onClick={() => {
              void handleSubmit();
            }}
            className={`${setupBtnPrimary} max-sm:flex-1`}
          >
            {state.kind === "sending" ? "Enviando…" : "Enviar al flujo real"}
          </button>
        </div>
      }
    >
      <div className="space-y-3">
        <p className="max-w-[56ch] text-sm text-text-muted">
          Usa la versión <strong>publicada</strong> y pasa por el mismo camino que un cliente. La
          conversación queda guardada como de prueba, con un código que empieza en arc-test-.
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
            placeholder="Escribí un mensaje como si fueras un cliente…"
            className="mt-1 w-full text-sm rounded-lg border border-border-subtle bg-surface p-3 text-text-main placeholder:text-text-muted focus:outline-none focus:ring-2 focus:ring-primary focus:border-primary resize-y"
          />
        </label>
        {state.kind === "error" ? (
          <div
            role="alert"
            className="bg-status-danger/10 border border-status-danger/40 rounded-xl p-4 text-sm text-status-danger"
          >
            <p>{state.message}</p>
            {state.code === "CONFIG_NOT_PUBLISHED" ? (
              <p className="mt-2 text-xs">
                Todavía no hay una versión publicada. Publicá un borrador antes
                de probar el flujo real.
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
            <div className="text-xs text-text-muted space-y-1">
              <p>Respondió la versión publicada.</p>
              <p>
                <span className="font-semibold">Código de la prueba:</span>{" "}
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
