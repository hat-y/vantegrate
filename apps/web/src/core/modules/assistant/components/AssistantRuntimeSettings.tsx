"use client";

// AssistantRuntimeSettings — admin client component backing
// /setup/agentes/general.
//
// Responsibilities:
//   - Render the version list (version-desc) and a detail panel.
//   - Maintain a single draft for both templateMarkdown AND the nested
//     assistantConfig so Save / Discard / lifecycle buttons share one dirty
//     flag.
//   - Surface failures in Spanish via role="alert"; announce successful
//     save through role="status" (aria-live="polite"). When a mutation
//     succeeds but the post-mutation refresh fails, surface a recoverable
//     alert pointing at a page refresh (the action's revalidatePath is
//     still the source of truth for the next server render).
//   - Block Preview / Chat Test / Publish whenever the form is dirty so the
//     backend never operates on stale persisted bytes. Same buttons stay
//     disabled while any save or lifecycle action is in flight (double-submit
//     guard). While lifecyclePending, also freeze the version selector and
//     the editable editor controls (without changing the visible read-only
//     styling used for non-draft rows).
//
// Architectural notes:
//   - The page (server component) resolves tenantId/botId from env vars,
//     performs ONE initial list fetch, and passes the serializable items (or
//     a serializable initialError envelope) to this component. We never call
//     listAssistantRuntimeConfigsAction on mount; refreshList is reserved
//     for post-mutation client re-sync.
//   - The component is intentionally a client component: it owns the editor,
//     modal flows, and pending/error state. Pure data fetching and
//     revalidation live in the server actions.
//   - The guardrails banner is a server-appended invariant; we surface it as
//     a role="note" so screen readers announce it once on load.
//   - Lifecycle handlers use the canonical `ActionResult<T>` envelope from
//     the actions module; no `as` cast is applied to the result.

import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useToast } from "@/core/components/ui/Toast";
import { useEffectivePermissions } from "@/core/auth/useEffectivePermissions";
import { ASSISTANT_RUNTIME_GRANT } from "@/core/setup/permissions/featureCatalog";
import { Bot } from "lucide-react";
import {
  SetupColumns,
  SetupEmpty,
  SetupPageHeader,
} from "@/core/setup/components/ui";
import { LoadError } from "@/core/components/errors/ErrorScreen";
import { userMessage } from "@/core/lib/errors/userError";
import {
  STATUS_LABELS,
  type ActionResult,
  type AssistantConfig,
  type AssistantRuntimeConfig,
} from "@/core/types/assistantRuntime";
import {
  archiveAssistantRuntimeConfigAction,
  duplicateAssistantRuntimeConfigAction,
  listAssistantRuntimeConfigsAction,
  patchAssistantRuntimeConfigAction,
  previewAssistantRuntimeConfigAction,
  publishAssistantRuntimeConfigAction,
} from "@/core/modules/assistant/lib/assistantRuntimeActions";
import AssistantVersionList from "./AssistantVersionList";
import AssistantTryBox from "./AssistantTryBox";
import ChatAssistantSettings, { type ChatAssistantState } from "./ChatAssistantSettings";
import AssistantGuardrailsBanner from "./AssistantGuardrailsBanner";
import AssistantDetailPanel, { type SaveState } from "./AssistantDetailPanel";
import AssistantPreviewModal, {
  type AssistantPreviewModalState,
} from "./AssistantPreviewModal";
import AssistantChatTestModal from "./AssistantChatTestModal";
import AssistantChatTestRealModal from "./AssistantChatTestRealModal";
import {
  buildRepresentativeSession,
  createDefaultAssistantConfig,
  isAssistantDraftSavable,
  isConfigDirty,
  pickInitialSelection,
  sortVersionsDesc,
} from "./assistantRuntimeHelpers";

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export interface AssistantRuntimeSettingsProps {
  /**
   * Server-loaded list of versions. The page performs the ONE initial fetch
   * server-side and passes the serializable envelope here. The component
   * never re-fetches on mount.
   */
  initialItems?: AssistantRuntimeConfig[];
  /**
   * When the page catches a recoverable backend failure (not a configuration
   * error), it passes the typed message + code here so the component renders
   * its error banner without re-issuing the request.
   */
  initialError?: { message: string; code?: string };
  /**
   * The server is not connected to the assistant (its deployment settings are missing): a calm
   * empty state with no technical details. The page logs the cause on the server.
   */
  notConfigured?: boolean;
  /** Who the assistant is in the company; left out, its section is not shown. */
  chatAssistant?: ChatAssistantState;
}

// ---------------------------------------------------------------------------
// Local state machines
// ---------------------------------------------------------------------------

type PreviewState = AssistantPreviewModalState;

type LifecycleKind = "save" | "publish" | "archive" | "duplicate";

/**
 * Recoverable alert rendered when a mutation succeeded (so the operator
 * sees that the change was applied) but the post-mutation refresh failed.
 * The action's `revalidatePath` is still the source of truth for the next
 * server render, so we just point at a manual page refresh.
 */
interface RefreshFailureNotice {
  /** Human-readable summary of what worked. */
  message: string;
  /** Optional typed code from the refresh attempt. */
  code?: string;
}

const DEFAULT_DRAFT_CONFIG: AssistantConfig = createDefaultAssistantConfig();

const ACTION_FAILED = "No se pudo completar la acción. Intentá de nuevo.";

// The editor is only mounted once there is data, so a successful «Reintentar» starts it fresh.
export default function AssistantRuntimeSettings({
  initialItems,
  initialError,
  notConfigured = false,
  chatAssistant,
}: AssistantRuntimeSettingsProps): React.ReactElement {
  if (notConfigured) {
    return (
      <section className="space-y-6">
        <PageHeader />
        <div role="status">
          <SetupEmpty
            icon={Bot}
            title="El asistente del chat todavía no está conectado en este entorno."
            description="Pedile a quien administra la instalación que lo conecte."
          />
        </div>
      </section>
    );
  }

  if (initialError) {
    return (
      <section className="space-y-6">
        <PageHeader />
        <LoadError
          title="No se pudo cargar la configuración"
          message={initialError.message}
        />
      </section>
    );
  }

  return <AssistantEditor initialItems={initialItems} chatAssistant={chatAssistant} />;
}

function AssistantEditor({
  initialItems,
  chatAssistant,
}: Pick<AssistantRuntimeSettingsProps, "initialItems" | "chatAssistant">): React.ReactElement {
  // Sort + select from the server-provided items. Defensive against an
  // undefined prop so legacy callers (and tests) still work.
  const initialSorted = useMemo(
    () => sortVersionsDesc(initialItems ?? []),
    [initialItems],
  );
  const initialSelection = useMemo(
    () => pickInitialSelection(initialSorted),
    [initialSorted],
  );

  const [items, setItems] = useState<AssistantRuntimeConfig[]>(initialSorted);
  const [selectedId, setSelectedId] = useState<string | null>(
    initialSelection?.id ?? null,
  );

  const selected = useMemo(
    () => items.find((i) => i.id === selectedId) ?? null,
    [items, selectedId],
  );

  // Draft state covers BOTH the prompt template and the nested config.
  const [draftTemplate, setDraftTemplate] = useState<string>(
    initialSelection?.templateMarkdown ?? "",
  );
  const [draftConfig, setDraftConfig] = useState<AssistantConfig>(
    initialSelection?.assistantConfig ?? DEFAULT_DRAFT_CONFIG,
  );

  const { toast } = useToast();
  const {
    permissions,
    loading: permissionsLoading,
    error: permissionsError,
  } = useEffectivePermissions();
  const canWrite = !permissionsError && permissions.has(ASSISTANT_RUNTIME_GRANT);
  const [save, setSave] = useState<SaveState>({ kind: "idle" });
  const [lifecycleKind, setLifecycleKind] = useState<LifecycleKind | null>(
    null,
  );
  const [previewOpen, setPreviewOpen] = useState(false);
  const [preview, setPreview] = useState<PreviewState>({ kind: "idle" });
  const [chatOpen, setChatOpen] = useState(false);
  const [chatTestRealOpen, setChatTestRealOpen] = useState(false);
  // Post-mutation refresh state — surfaced as a recoverable alert when a
  // mutation succeeded but refreshList failed.
  const [refreshFailure, setRefreshFailure] =
    useState<RefreshFailureNotice | null>(null);

  const isDirty = selected
    ? isConfigDirty(
        { templateMarkdown: draftTemplate, assistantConfig: draftConfig },
        {
          templateMarkdown: selected.templateMarkdown,
          assistantConfig: selected.assistantConfig,
        },
      )
    : false;
  const draftSavable = selected
    ? isAssistantDraftSavable(
        { templateMarkdown: draftTemplate, assistantConfig: draftConfig },
        {
          templateMarkdown: selected.templateMarkdown,
          assistantConfig: selected.assistantConfig,
        },
      )
    : false;
  const attendant = chatAssistant ? (
    <ChatAssistantSettings
      state={chatAssistant}
      canWrite={canWrite}
      checking={permissionsLoading}
    />
  ) : null;

  // While any lifecycle (save/publish/archive/duplicate) request is in flight,
  // all lifecycle buttons + the modal triggers + the version selector + the
  // editor controls must stay disabled to block double-submit and stale
  // selection races.
  const lifecyclePending = lifecycleKind !== null;

  // -------------------------------------------------------------------------
  // Selection
  // -------------------------------------------------------------------------

  const selectConfig = useCallback((next: AssistantRuntimeConfig) => {
    setSelectedId(next.id);
    setDraftTemplate(next.templateMarkdown);
    setDraftConfig(next.assistantConfig);
    setSave({ kind: "idle" });
    setLifecycleKind(null);
    setRefreshFailure(null);
  }, []);

  // -------------------------------------------------------------------------
  // Refresh after mutation. Returns true when the refresh succeeded; the
  // caller decides whether to surface a recoverable alert when the mutation
  // itself succeeded but the refresh did not.
  // -------------------------------------------------------------------------

  const refreshList = useCallback(
    async (
      fallbackSelectionId: string | null,
    ): Promise<{ ok: boolean; error?: string; code?: string }> => {
      try {
        const result = await listAssistantRuntimeConfigsAction();
        if (!result || !result.ok) {
          return {
            ok: false,
            error: result && !result.ok ? result.error : "refresh_failed",
            code: result && !result.ok ? result.code : undefined,
          };
        }
        const next = sortVersionsDesc(result.value.items);
        setItems(next);
        const stillThere = fallbackSelectionId
          ? next.find((i) => i.id === fallbackSelectionId)
          : undefined;
        if (stillThere) {
          setDraftTemplate(stillThere.templateMarkdown);
          setDraftConfig(stillThere.assistantConfig);
        } else {
          const initial = pickInitialSelection(next);
          setSelectedId(initial?.id ?? null);
          setDraftTemplate(initial?.templateMarkdown ?? "");
          setDraftConfig(initial?.assistantConfig ?? DEFAULT_DRAFT_CONFIG);
        }
        return { ok: true };
      } catch (err) {
        return {
          ok: false,
          error: userMessage(err, "No se pudo actualizar la configuración. Intentá de nuevo."),
        };
      }
    },
    [],
  );

  /**
   * If the lifecycle mutation succeeded but refreshList failed, surface a
   * recoverable alert pointing at a manual page refresh.
   */
  const maybeSurfaceRefreshFailure = useCallback(
    (
      mutationOk: boolean,
      refresh: { ok: boolean; error?: string; code?: string },
      mutationLabel: string,
    ): void => {
      if (!mutationOk) {
        // The mutation itself failed — that error is already shown elsewhere.
        setRefreshFailure(null);
        return;
      }
      if (refresh.ok) {
        setRefreshFailure(null);
        return;
      }
      setRefreshFailure({
        message: `${mutationLabel} se aplicó, pero la lista no se pudo refrescar. Recargá la página para ver el estado actualizado.`,
        code: refresh.code,
      });
    },
    [],
  );

  // -------------------------------------------------------------------------
  // Save
  // -------------------------------------------------------------------------

  // The retry button lives in a toast; always run the latest save handler.
  const saveRef = useRef<() => Promise<void>>(async () => {});

  const handleSave = useCallback(async () => {
    if (!selected) return;
    if (!draftSavable) return;
    if (lifecyclePending) return;
    setLifecycleKind("save");
    setSave({ kind: "saving" });
    try {
      const result: ActionResult<AssistantRuntimeConfig> =
        await patchAssistantRuntimeConfigAction({
          id: selected.id,
          templateMarkdown: draftTemplate,
          assistantConfig: draftConfig,
        });
      if (result.ok) {
        const updated = result.value;
        setItems((current) =>
          current.map((i) => (i.id === updated.id ? updated : i)),
        );
        setDraftTemplate(updated.templateMarkdown);
        setDraftConfig(updated.assistantConfig);
        setSave({ kind: "saved" });
      } else {
        setSave({ kind: "error", message: result.error, code: result.code });
      }
    } catch {
      // The action threw instead of returning `ok:false`: leave the saving
      // state, keep the edits and offer a retry.
      setSave({ kind: "idle" });
      toast({
        type: "error",
        title: "No se pudo guardar. Reintentá.",
        action: { label: "Reintentar", onClick: () => void saveRef.current() },
      });
    } finally {
      setLifecycleKind(null);
    }
  }, [
    selected,
    draftSavable,
    lifecyclePending,
    draftTemplate,
    draftConfig,
    toast,
  ]);

  // Layout effect: «Reintentar» in the error toast must call the save of the render that shows it.
  useLayoutEffect(() => {
    saveRef.current = handleSave;
  }, [handleSave]);

  const handleDiscard = useCallback(() => {
    if (!selected) return;
    setDraftTemplate(selected.templateMarkdown);
    setDraftConfig(selected.assistantConfig);
    setSave({ kind: "idle" });
  }, [selected]);

  // -------------------------------------------------------------------------
  // Lifecycle actions
  //
  // Generic over the runner's success value so we never cast a publish
  // envelope to AssistantRuntimeConfig, and never widen the union to accept
  // an `id` field that the publish response does not have.
  // -------------------------------------------------------------------------

  const runLifecycle = useCallback(
    async <T,>(
      kind: LifecycleKind,
      runner: () => Promise<ActionResult<T>>,
    ): Promise<{ mutationOk: boolean; value?: T }> => {
      if (lifecyclePending) {
        return { mutationOk: false };
      }
      setLifecycleKind(kind);
      try {
        const result = await runner();
        if (!result.ok) {
          setSave({ kind: "error", message: result.error, code: result.code });
          return { mutationOk: false };
        }
        return { mutationOk: true, value: result.value };
      } catch (err) {
        setSave({ kind: "error", message: userMessage(err, ACTION_FAILED) });
        return { mutationOk: false };
      } finally {
        setLifecycleKind(null);
      }
    },
    [lifecyclePending],
  );

  const handlePublish = useCallback(async () => {
    if (!selected) return;
    if (isDirty) return;
    const mutationLabel = "La publicación";
    const outcome = await runLifecycle("publish", async () => {
      const r = await publishAssistantRuntimeConfigAction({ id: selected.id });
      return r;
    });
    if (!outcome.mutationOk) return;
    const refresh = await refreshList(selected.id);
    maybeSurfaceRefreshFailure(true, refresh, mutationLabel);
  }, [
    selected,
    isDirty,
    runLifecycle,
    refreshList,
    maybeSurfaceRefreshFailure,
  ]);

  const handleArchive = useCallback(async () => {
    if (!selected) return;
    const mutationLabel = "El archivado";
    const outcome = await runLifecycle<AssistantRuntimeConfig>(
      "archive",
      async () => {
        const r = await archiveAssistantRuntimeConfigAction({
          id: selected.id,
        });
        return r;
      },
    );
    if (!outcome.mutationOk) return;
    const refresh = await refreshList(selected.id);
    maybeSurfaceRefreshFailure(true, refresh, mutationLabel);
  }, [selected, runLifecycle, refreshList, maybeSurfaceRefreshFailure]);

  const handleDuplicate = useCallback(async () => {
    if (!selected) return;
    const mutationLabel = "La duplicación";
    const outcome = await runLifecycle<AssistantRuntimeConfig>(
      "duplicate",
      async () => {
        const r = await duplicateAssistantRuntimeConfigAction({
          id: selected.id,
        });
        return r;
      },
    );
    if (!outcome.mutationOk || !outcome.value) return;
    // Duplicate returns the freshly-created draft row. Adopt it as the
    // selected baseline so the operator can immediately edit it.
    const newRow = outcome.value;
    setSelectedId(newRow.id);
    setDraftTemplate(newRow.templateMarkdown);
    setDraftConfig(newRow.assistantConfig);
    const refreshed = await refreshList(newRow.id);
    maybeSurfaceRefreshFailure(true, refreshed, mutationLabel);
  }, [selected, runLifecycle, refreshList, maybeSurfaceRefreshFailure]);

  // -------------------------------------------------------------------------
  // Preview / chat-test
  // -------------------------------------------------------------------------

  const handleOpenPreview = useCallback(async () => {
    if (!selected) return;
    if (isDirty) return;
    setPreview({ kind: "loading" });
    setPreviewOpen(true);
    try {
      const result = await previewAssistantRuntimeConfigAction({
        id: selected.id,
        session: buildRepresentativeSession(),
      });
      if (result.ok) {
        setPreview({ kind: "ready", value: result.value });
      } else {
        setPreview({ kind: "error", message: result.error });
      }
    } catch (err) {
      setPreview({
        kind: "error",
        message: userMessage(err, "No se pudo generar la vista previa. Intentá de nuevo."),
      });
    }
  }, [selected, isDirty]);

  const handleClosePreview = useCallback(() => {
    setPreviewOpen(false);
    setPreview({ kind: "idle" });
  }, []);

  // -------------------------------------------------------------------------
  // Render branches
  // -------------------------------------------------------------------------

  if (items.length === 0) {
    return (
      <section className="space-y-6">
        <PageHeader />
        <div role="status">
          <SetupEmpty
            icon={Bot}
            title="Todavía no hay versiones del asistente del chat."
            description="La primera no se puede crear desde esta pantalla. Pedile a soporte de Vantegrate que inicialice el asistente del chat."
          />
        </div>
        {attendant}
        <AssistantGuardrailsBanner />
      </section>
    );
  }

  return (
    <section
      className="space-y-5"
      aria-busy={lifecyclePending || undefined}
    >
      <PageHeader />

      {refreshFailure ? (
        <div
          role="alert"
          data-refresh-failure="true"
          className="bg-status-warning/10 border border-status-warning/40 rounded-xl p-4 text-sm text-status-warning"
        >
          <p className="font-semibold">
            Operación aplicada, pero la lista no se pudo refrescar.
          </p>
          <p className="mt-1">{refreshFailure.message}</p>
          <p className="mt-2 text-xs text-status-warning/80">
            Recargá la página para ver el estado actualizado.
          </p>
        </div>
      ) : null}

      <SetupColumns
        aside={
          <AssistantTryBox
            blocked={lifecyclePending}
            isDirty={isDirty}
            hasPublished={items.some((i) => i.status === "published")}
            onOpenPreview={handleOpenPreview}
            onOpenChat={() => setChatOpen(true)}
            onOpenChatReal={() => setChatTestRealOpen(true)}
          />
        }
      >
        {attendant}

        <AssistantVersionList
          items={items}
          selectedId={selectedId}
          onSelect={selectConfig}
          disabled={lifecyclePending}
        />

        {selected ? (
          <AssistantDetailPanel
            config={selected}
            draftTemplate={draftTemplate}
            draftConfig={draftConfig}
            onChangeTemplate={setDraftTemplate}
            onChangeConfig={setDraftConfig}
            save={save}
            isDirty={isDirty}
            draftSavable={draftSavable}
            lifecyclePending={lifecyclePending}
            onSave={handleSave}
            onDiscard={handleDiscard}
            onPublish={handlePublish}
            onArchive={handleArchive}
            onDuplicate={handleDuplicate}
            canWrite={canWrite}
          />
        ) : null}

        <AssistantGuardrailsBanner />
      </SetupColumns>

      {/* Polite live region for save success; rendered after the panel so
          screen readers don't preempt earlier announcements. */}
      <p
        role="status"
        aria-live="polite"
        className="sr-only"
        data-save-status={save.kind}
      >
        {save.kind === "saved" ? "Cambios guardados." : ""}
      </p>

      <AssistantPreviewModal
        open={previewOpen}
        state={preview}
        onClose={handleClosePreview}
      />

      <AssistantChatTestModal
        open={chatOpen}
        configId={selected?.id ?? null}
        onClose={() => setChatOpen(false)}
      />
      <AssistantChatTestRealModal
        open={chatTestRealOpen}
        configId={selected?.id ?? null}
        onClose={() => setChatTestRealOpen(false)}
      />
    </section>
  );
}

function PageHeader(): React.ReactElement {
  return (
    <SetupPageHeader
      crumbs={[
        { label: "Configuración", href: "/setup" },
        { label: "Sellium" },
        { label: "Asistente del chat" },
      ]}
      title="Asistente del chat"
      description="Responde primero en el chat."
    />
  );
}

// ---------------------------------------------------------------------------
// Re-exports used by existing test fixtures (kept stable for back-compat).
// ---------------------------------------------------------------------------

export { STATUS_LABELS };
