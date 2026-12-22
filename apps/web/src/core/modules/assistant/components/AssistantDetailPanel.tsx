"use client";

// AssistantDetailPanel — the selected version: status and lifecycle buttons,
// then one row per theme that opens in place (editable on drafts only).
// The component owns no
// state; everything flows in via props so the parent can keep a single
// draft and a single pending state. Without `canWrite` (the grant
// `tool.assistant-runtime:execute`) it only shows: no edit, publish, archive or
// duplicate control is offered.

import { ChevronRight } from "lucide-react";
import {
  SetupSection,
  setupBtn,
  setupBtnPrimary,
  setupInput,
} from "@/core/setup/components/ui";
import type {
  AssistantConfig,
  AssistantRuntimeConfig,
} from "@/core/types/assistantRuntime";
import {
  STATUS_LABELS,
  TEMPLATE_MARKDOWN_MAX,
} from "@/core/types/assistantRuntime";
import AssistantStructuredFields from "./AssistantStructuredFields";
import PersonalityPromptLibraryEditor from "./PersonalityPromptLibraryEditor";

export type SaveState =
  | { kind: "idle" }
  | { kind: "saving" }
  | { kind: "saved" }
  | { kind: "error"; message: string; code?: string };

export interface AssistantDetailPanelProps {
  config: AssistantRuntimeConfig;
  draftTemplate: string;
  draftConfig: AssistantConfig;
  onChangeTemplate: (next: string) => void;
  onChangeConfig: (next: AssistantConfig) => void;
  save: SaveState;
  isDirty: boolean;
  /**
   * True when the draft is dirty AND every backend-required field (template
   * bounds + structured required fields) is satisfied. Drives the Save
   * button enabled state.
   */
  draftSavable: boolean;
  lifecyclePending: boolean;
  onSave: () => void;
  onDiscard: () => void;
  onPublish: () => void;
  onArchive: () => void;
  onDuplicate: () => void;
  /** The person holds `tool.assistant-runtime:execute`; false while it is unknown. */
  canWrite: boolean;
}

export const DIRTY_RECOVERY_COPY =
  "Guardá los cambios antes de previsualizar, probar en chat o publicar.";

function AssistantRow({
  title,
  action,
  children,
}: {
  title: string;
  action: string;
  children: React.ReactNode;
}): React.ReactElement {
  return (
    <details className="group">
      <summary className="flex min-h-14 cursor-pointer select-none list-none items-center gap-3 rounded-lg focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary [&::-webkit-details-marker]:hidden">
        <span className="min-w-0 flex-1 text-base text-text-main">{title}</span>
        <span className="text-sm text-text-muted">{action}</span>
        <ChevronRight
          className="size-4 shrink-0 text-text-muted transition-transform group-open:rotate-90"
          aria-hidden="true"
        />
      </summary>
      <div className="space-y-2 pb-4 pt-1">{children}</div>
    </details>
  );
}

export default function AssistantDetailPanel({
  config,
  draftTemplate,
  draftConfig,
  onChangeTemplate,
  onChangeConfig,
  save,
  isDirty,
  draftSavable,
  lifecyclePending,
  onSave,
  onDiscard,
  onPublish,
  onArchive,
  onDuplicate,
  canWrite,
}: AssistantDetailPanelProps): React.ReactElement {
  const canEdit = canWrite && config.status === "draft";
  const saveInFlight = save.kind === "saving";
  // Every interactive control freezes while a lifecycle request is in flight.
  const lockForLifecycle = lifecyclePending;

  const rowAction = canEdit ? "Editar" : "Ver";
  const fields = (group: "identity" | "voice" | "conversation") =>
    canEdit ? (
      <AssistantStructuredFields
        group={group}
        heading={null}
        value={draftConfig}
        onChange={onChangeConfig}
        editable
        disabled={lockForLifecycle}
      />
    ) : (
      <AssistantStructuredFields
        group={group}
        heading={null}
        value={config.assistantConfig}
        onChange={() => undefined}
        editable={false}
      />
    );

  return (
    <div
      className="space-y-5"
      aria-busy={lockForLifecycle || saveInFlight || undefined}
    >
      <SetupSection
        id="assistant-version"
        title={config.assistantConfig.identity.name || "Sin nombre"}
        hint={`${STATUS_LABELS[config.status]} · versión ${config.version}`}
        actions={
          !canWrite ? null : canEdit ? (
            <button
              type="button"
              onClick={onPublish}
              disabled={isDirty || lockForLifecycle}
              aria-disabled={isDirty || lockForLifecycle}
              aria-busy={lockForLifecycle || undefined}
              title={isDirty ? DIRTY_RECOVERY_COPY : undefined}
              className={setupBtnPrimary}
            >
              Publicar
            </button>
          ) : (
            <>
              <button
                type="button"
                onClick={onDuplicate}
                disabled={lockForLifecycle}
                aria-disabled={lockForLifecycle}
                aria-busy={lockForLifecycle || undefined}
                className={setupBtn}
              >
                Duplicar
              </button>
              {config.status !== "archived" ? (
                <button
                  type="button"
                  onClick={onArchive}
                  disabled={lockForLifecycle}
                  aria-disabled={lockForLifecycle}
                  aria-busy={lockForLifecycle || undefined}
                  className={`${setupBtn} text-status-warning`}
                >
                  Archivar
                </button>
              ) : null}
            </>
          )
        }
      >
        {canWrite ? null : (
          <p
            role="note"
            className="rounded-lg border border-status-info/30 bg-status-info-soft px-3 py-2 text-sm text-status-info"
          >
            Solo lectura. Podés ver las versiones del asistente; cambiarlas lo hace quien
            administra el asistente del chat.
          </p>
        )}

        {isDirty ? (
          <p
            role="note"
            className="rounded-lg border border-status-warning/40 bg-status-warning-soft px-3 py-2 text-sm text-status-warning"
          >
            {DIRTY_RECOVERY_COPY}
          </p>
        ) : null}

        {save.kind === "error" ? (
          <div
            role="alert"
            className="rounded-lg border border-status-danger/40 bg-status-danger-soft px-3 py-2 text-sm text-status-danger"
          >
            <p>{save.message}</p>
          </div>
        ) : null}
      </SetupSection>

      <SetupSection
        id="assistant-knows"
        title="Qué sabe y cómo habla"
        hint="Lo que usa para responder."
      >
        <div className="divide-y divide-border-subtle border-t border-border-subtle">
          <AssistantRow title="Cómo se presenta" action={rowAction}>
            {fields("identity")}
          </AssistantRow>
          <AssistantRow title="Cómo habla" action={rowAction}>
            {fields("voice")}
          </AssistantRow>
          <AssistantRow title="Qué pide y qué ofrece" action={rowAction}>
            {fields("conversation")}
          </AssistantRow>
          <AssistantRow title="Instrucciones" action={rowAction}>
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor="assistant-runtime-template"
                className="block text-sm font-semibold text-text-main"
              >
                Prompt del sistema
              </label>
              <span
                className={`text-xs font-mono ${
                  draftTemplate.length > TEMPLATE_MARKDOWN_MAX
                    ? "text-status-danger"
                    : "text-text-muted"
                }`}
              >
                {draftTemplate.length.toLocaleString("es-AR")} /{" "}
                {TEMPLATE_MARKDOWN_MAX.toLocaleString("es-AR")}
              </span>
            </div>
            {canEdit ? (
              <textarea
                id="assistant-runtime-template"
                value={draftTemplate}
                onChange={(event) => onChangeTemplate(event.target.value)}
                rows={12}
                required
                maxLength={TEMPLATE_MARKDOWN_MAX}
                disabled={lockForLifecycle}
                aria-disabled={lockForLifecycle || undefined}
                className={`${setupInput} resize-y py-2 font-mono`}
                placeholder="Sos un agente de Vantegrate. Respondé siempre en español neutro…"
              />
            ) : (
              <pre className="w-full whitespace-pre-wrap rounded-lg border border-border-subtle bg-surface-alt p-3 font-mono text-sm text-text-main [overflow-wrap:anywhere]">
                {config.templateMarkdown}
              </pre>
            )}
          </AssistantRow>
          <AssistantRow title="Textos de los estilos" action={rowAction}>
            <PersonalityPromptLibraryEditor
              value={canEdit ? draftConfig : config.assistantConfig}
              onChange={onChangeConfig}
              editable={canEdit}
              disabled={lockForLifecycle}
            />
          </AssistantRow>
        </div>

        {canEdit ? (
          <div className="flex flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              onClick={onDiscard}
              disabled={!isDirty || saveInFlight || lockForLifecycle}
              aria-disabled={!isDirty || saveInFlight || lockForLifecycle}
              className={`${setupBtn} max-sm:flex-1`}
            >
              Descartar cambios
            </button>
            <button
              type="button"
              onClick={onSave}
              disabled={!draftSavable || saveInFlight || lockForLifecycle}
              aria-disabled={!draftSavable || saveInFlight || lockForLifecycle}
              aria-busy={saveInFlight || undefined}
              title={
                isDirty && !draftSavable
                  ? "Revisá los campos obligatorios antes de guardar."
                  : undefined
              }
              className={`${setupBtnPrimary} max-sm:flex-1`}
            >
              {saveInFlight ? "Guardando…" : "Guardar borrador"}
            </button>
          </div>
        ) : null}
      </SetupSection>
    </div>
  );
}
