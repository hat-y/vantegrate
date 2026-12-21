"use client";

// AssistantDetailPanel — right-hand side of the settings page: status header,
// lifecycle buttons, structured-fields editor (drafts only), prompt
// template editor (drafts only), and modal triggers. The component owns no
// state; everything flows in via props so the parent can keep a single
// draft and a single pending state. Without `canWrite` (the grant
// `tool.assistant-runtime:execute`) it only shows: no edit, publish, archive or
// duplicate control is offered.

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
  onOpenPreview: () => void;
  onOpenChat: () => void;
  onOpenChatReal: () => void;
  hasPublished: boolean;
  /** The person holds `tool.assistant-runtime:execute`; false while it is unknown. */
  canWrite: boolean;
}

const DIRTY_RECOVERY_COPY =
  "Guardá los cambios antes de previsualizar, probar en chat o publicar.";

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
  onOpenPreview,
  onOpenChat,
  onOpenChatReal,
  hasPublished,
  canWrite,
}: AssistantDetailPanelProps): React.ReactElement {
  const canEdit = canWrite && config.status === "draft";
  const dirtyGuardTitle = DIRTY_RECOVERY_COPY;
  const saveInFlight = save.kind === "saving";
  // Every interactive control freezes while a lifecycle request is in flight.
  const lockForLifecycle = lifecyclePending;

  return (
    <div
      className="space-y-4"
      aria-busy={lockForLifecycle || saveInFlight || undefined}
    >
      <header className="flex items-center justify-between gap-3">
        <div>
          <p className="text-xs uppercase tracking-wide text-text-muted">
            {STATUS_LABELS[config.status]} · versión {config.version}
          </p>
          <h2 className="text-base font-semibold text-text-main">
            {config.assistantConfig.identity.name || "Sin nombre"}
          </h2>
        </div>
        <div className="flex items-center gap-2">
          {!canWrite ? null : canEdit ? (
            <button
              type="button"
              onClick={onPublish}
              disabled={isDirty || lockForLifecycle}
              aria-disabled={isDirty || lockForLifecycle}
              aria-busy={lockForLifecycle || undefined}
              title={isDirty ? dirtyGuardTitle : undefined}
              className="px-3 py-1.5 text-xs font-semibold rounded-lg bg-primary text-white hover:opacity-90 disabled:opacity-40 disabled:cursor-not-allowed transition-opacity"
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
                className="px-3 py-1.5 text-xs font-semibold rounded-lg border border-border-subtle bg-surface text-text-main hover:bg-surface-alt disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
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
                  className="px-3 py-1.5 text-xs font-semibold rounded-lg border border-status-warning/50 text-status-warning hover:bg-status-warning/10 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                >
                  Archivar
                </button>
              ) : null}
            </>
          )}
        </div>
      </header>

      {canWrite ? null : (
        <p
          role="note"
          className="text-xs text-status-info bg-status-info-soft border border-status-info/30 rounded-lg px-3 py-2"
        >
          Solo lectura. Podés ver las versiones del asistente; cambiarlas lo hace quien
          administra el asistente del chat.
        </p>
      )}

      {isDirty ? (
        <p
          role="note"
          className="text-xs text-status-warning bg-status-warning/10 border border-status-warning/40 rounded-lg px-3 py-2"
        >
          {DIRTY_RECOVERY_COPY}
        </p>
      ) : null}

      {save.kind === "error" ? (
        <div
          role="alert"
          className="bg-status-danger/10 border border-status-danger/40 rounded-xl p-4 text-sm text-status-danger"
        >
          <p>{save.message}</p>
          {save.code ? (
            <p className="mt-1 text-xs">
              Código: <span className="font-mono">{save.code}</span>
            </p>
          ) : null}
        </div>
      ) : null}

      {canEdit ? (
        <AssistantStructuredFields
          value={draftConfig}
          onChange={onChangeConfig}
          editable
          disabled={lockForLifecycle}
        />
      ) : (
        <AssistantStructuredFields
          value={config.assistantConfig}
          onChange={() => undefined}
          editable={false}
        />
      )}

      <PersonalityPromptLibraryEditor
        value={canEdit ? draftConfig : config.assistantConfig}
        onChange={onChangeConfig}
        editable={canEdit}
        disabled={lockForLifecycle}
      />

      <section className="bg-surface border border-border-subtle rounded-xl p-4 space-y-2">
        <div className="flex items-center justify-between">
          <label
            htmlFor="assistant-runtime-template"
            className="block text-xs font-semibold text-text-main"
          >
            Prompt del sistema
          </label>
          <span
            className={`text-[11px] font-mono ${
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
            className="w-full text-sm font-mono leading-relaxed rounded-lg border border-border-subtle bg-surface-alt p-3 text-text-main placeholder:text-text-muted focus:outline-none focus:ring-2 focus:ring-primary focus:border-primary resize-y disabled:opacity-60 disabled:cursor-not-allowed"
            placeholder="Sos un agente de Vantegrate. Respondé siempre en español neutro…"
          />
        ) : (
          <pre className="w-full text-sm font-mono leading-relaxed rounded-lg border border-border-subtle bg-surface-alt p-3 text-text-main whitespace-pre-wrap">
            {config.templateMarkdown}
          </pre>
        )}
        {canEdit ? (
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={onDiscard}
              disabled={!isDirty || saveInFlight || lockForLifecycle}
              aria-disabled={!isDirty || saveInFlight || lockForLifecycle}
              className="px-3 py-1.5 text-xs font-semibold rounded-lg border border-border-subtle bg-surface text-text-main hover:bg-surface-alt disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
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
                !isDirty
                  ? undefined
                  : !draftSavable
                    ? "Revisá los campos obligatorios antes de guardar."
                    : undefined
              }
              className="px-3 py-1.5 text-xs font-semibold rounded-lg bg-primary text-white hover:opacity-90 disabled:opacity-40 disabled:cursor-not-allowed transition-opacity"
            >
              {saveInFlight ? "Guardando…" : "Guardar borrador"}
            </button>
          </div>
        ) : null}
      </section>

      <div className="flex items-center justify-end gap-2">
        <button
          type="button"
          onClick={onOpenPreview}
          disabled={isDirty || lockForLifecycle}
          aria-disabled={isDirty || lockForLifecycle}
          title={isDirty ? dirtyGuardTitle : undefined}
          className="px-3 py-1.5 text-xs font-semibold rounded-lg border border-border-subtle bg-surface text-text-main hover:bg-surface-alt disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
        >
          Vista previa
        </button>
        <button
          type="button"
          onClick={onOpenChat}
          disabled={isDirty || lockForLifecycle}
          aria-disabled={isDirty || lockForLifecycle}
          title={isDirty ? dirtyGuardTitle : undefined}
          className="px-3 py-1.5 text-xs font-semibold rounded-lg border border-border-subtle bg-surface text-text-main hover:bg-surface-alt disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
        >
          Probar en chat
        </button>

        <button
          type="button"
          onClick={onOpenChatReal}
          disabled={isDirty || lockForLifecycle || !hasPublished}
          aria-disabled={isDirty || lockForLifecycle || !hasPublished}
          title={
            !hasPublished
              ? "Publicá un draft antes de probar el flujo real"
              : isDirty
                ? dirtyGuardTitle
                : undefined
          }
          className="px-3 py-1.5 text-xs font-semibold rounded-lg border border-border-subtle bg-surface text-text-main hover:bg-surface-alt disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
        >
          Probar en chat real
        </button>
      </div>
    </div>
  );
}
