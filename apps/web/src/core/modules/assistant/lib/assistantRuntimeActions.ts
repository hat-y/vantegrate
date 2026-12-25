"use server";

// ---------------------------------------------------------------------------
// src/core/modules/assistant/lib/assistantRuntimeActions.ts
//
// Server actions backing the /setup/agentes/general page. Every action:
//   1. Asks for `setup:manage` through /api/v1/auth/me (the session token carries
//      no role). The API asks for it again, with the assistant's own grant.
//   2. NEVER accepts tenantId / botId from the caller. Those are resolved
//      inside the client from env vars. Action inputs are limited to id + payload.
//   3. Decodes backend errors into the discriminated `ActionResult<T>`.
//   4. Calls `revalidatePath('/setup/agentes/general')` after every successful
//      mutation so the next render of the page sees the fresh row.
//
// Mutations covered: patch, publish, archive, duplicate.
// Read actions: list (no revalidation needed).
// Modal-backed actions: preview, chat-test (no revalidation — these produce
// transient output, not persisted state).
//
// All exports are async (required by Next 16 for `'use server'` files). Pure
// helpers live in a sibling module when needed.
//
// IMPORTANT — public surface: this file is a top-level `'use server'` module,
// so its ONLY public exports may be async Server Functions. Type and interface
// declarations (and value re-export blocks like `export type { ... }`) MUST
// stay out of this file: Turbopack walks every public `export` and calls
// `registerServerReference(...)` on the name; a name that resolves to
// `undefined` at runtime (because the TS compiler stripped the type) crashes
// the chunk with `ReferenceError: <name> is not defined`. The
// `ActionResult<T>` envelope and `ActionValidationIssue` shape live in
// `src/core/types/assistantRuntime.ts` for that reason.
// ---------------------------------------------------------------------------

import { safeFieldDetail, userMessage } from "@/core/lib/errors/userError";
import "server-only";
import type { ChatAssistantDto } from "@vantegrate/api-types";
import { revalidatePath } from "next/cache";
import { canManageSetup, fetchMe } from "@/core/auth/me";
import {
  archiveAssistantRuntimeConfig,
  chatTestAssistantRuntimeConfig,
  chatTestRealAssistantRuntimeConfig,
  duplicateAssistantRuntimeConfig,
  listAssistantRuntimeConfigs,
  patchAssistantRuntimeConfig,
  previewAssistantRuntimeConfig,
  publishAssistantRuntimeConfig,
  updateChatAssistant,
  type ChatTestAssistantRuntimeConfigInput,
  type PatchAssistantRuntimeConfigInput,
  type PreviewAssistantRuntimeConfigInput,
} from "./assistantRuntimeClient";
import {
  AssistantRuntimeError,
  type ActionResult,
  type ActionValidationIssue,
  type AssistantChatTestRealResponse,
  type AssistantChatTestResponse,
  type AssistantPreviewResponse,
  type AssistantRuntimeConfig,
  type AssistantRuntimeConfigListEnvelope,
} from "@/core/types/assistantRuntime";

// ---------------------------------------------------------------------------
// Session guard
// ---------------------------------------------------------------------------

async function guardSetupManage(): Promise<
  { ok: true } | { ok: false; result: ActionResult<never> }
> {
  const me = await fetchMe();
  if (me.kind === "no-session" || me.kind === "rejected") {
    return {
      ok: false,
      result: { ok: false, error: "Sesión requerida.", code: "UNAUTHORIZED" },
    };
  }
  if (me.kind === "error") {
    return {
      ok: false,
      result: {
        ok: false,
        error: "No se pudo verificar tu sesión. Intentá de nuevo.",
        code: "UPSTREAM_ERROR",
      },
    };
  }
  if (!canManageSetup(me)) {
    return {
      ok: false,
      result: {
        ok: false,
        error: "No tenés permisos para modificar esta configuración.",
        code: "FORBIDDEN",
      },
    };
  }
  return { ok: true };
}

function errorFromCaught(err: unknown): ActionResult<never> {
  if (err instanceof AssistantRuntimeError) {
    return {
      ok: false,
      error: userMessage(err, "Acción no completada."),
      code: err.code,
      ...(Array.isArray(err.issues)
        ? {
            issues: (err.issues as ActionValidationIssue[]).map((issue) => ({
              ...issue,
              message: safeFieldDetail(issue.message ?? ""),
            })),
          }
        : {}),
    };
  }
  if (err instanceof Error) {
    return { ok: false, error: userMessage(err, "Acción no completada."), code: "INTERNAL_ERROR" };
  }
  return { ok: false, error: "Acción no completada.", code: "INTERNAL_ERROR" };
}

function inputError(
  message: string,
  code = "VALIDATION_ERROR",
): ActionResult<never> {
  return { ok: false, error: message, code };
}

// ---------------------------------------------------------------------------
// Read
// ---------------------------------------------------------------------------

export async function listAssistantRuntimeConfigsAction(): Promise<
  ActionResult<AssistantRuntimeConfigListEnvelope>
> {
  const guard = await guardSetupManage();
  if (!guard.ok) return guard.result;
  try {
    const value = await listAssistantRuntimeConfigs();
    return { ok: true, value };
  } catch (err: unknown) {
    return errorFromCaught(err);
  }
}

// ---------------------------------------------------------------------------
// Mutations (revalidate)
// ---------------------------------------------------------------------------

export async function patchAssistantRuntimeConfigAction(
  input: PatchAssistantRuntimeConfigInput,
): Promise<ActionResult<AssistantRuntimeConfig>> {
  const guard = await guardSetupManage();
  if (!guard.ok) return guard.result;

  if (typeof input?.id !== "string" || input.id.trim().length === 0) {
    return inputError("Falta el identificador de la versión.");
  }
  if (
    typeof input.templateMarkdown !== "string" &&
    typeof input.assistantConfig === "undefined"
  ) {
    return inputError(
      "Tenés que cambiar el prompt o la configuración del asistente.",
    );
  }

  try {
    const value = await patchAssistantRuntimeConfig(input);
    revalidatePath("/setup/agentes/general");
    return { ok: true, value };
  } catch (err: unknown) {
    return errorFromCaught(err);
  }
}

export async function saveChatAssistantAction(input: {
  userId: string | null;
  botId: string | null;
}): Promise<ActionResult<ChatAssistantDto>> {
  const guard = await guardSetupManage();
  if (!guard.ok) return guard.result;
  try {
    const value = await updateChatAssistant({
      userId: input.userId ?? undefined,
      botId: input.botId ?? undefined,
    });
    revalidatePath("/setup/agentes/general");
    return { ok: true, value };
  } catch (err: unknown) {
    return errorFromCaught(err);
  }
}

export async function publishAssistantRuntimeConfigAction(input: {
  id: string;
}): Promise<
  ActionResult<{
    configId: string;
    previousPublishedId: string | null;
    status: "published";
  }>
> {
  const guard = await guardSetupManage();
  if (!guard.ok) return guard.result;
  if (typeof input?.id !== "string" || input.id.trim().length === 0) {
    return inputError("Falta el identificador de la versión.");
  }
  try {
    const value = await publishAssistantRuntimeConfig(input.id);
    revalidatePath("/setup/agentes/general");
    return { ok: true, value };
  } catch (err: unknown) {
    return errorFromCaught(err);
  }
}

export async function archiveAssistantRuntimeConfigAction(input: {
  id: string;
}): Promise<ActionResult<AssistantRuntimeConfig>> {
  const guard = await guardSetupManage();
  if (!guard.ok) return guard.result;
  if (typeof input?.id !== "string" || input.id.trim().length === 0) {
    return inputError("Falta el identificador de la versión.");
  }
  try {
    const value = await archiveAssistantRuntimeConfig(input.id);
    revalidatePath("/setup/agentes/general");
    return { ok: true, value };
  } catch (err: unknown) {
    return errorFromCaught(err);
  }
}

export async function duplicateAssistantRuntimeConfigAction(input: {
  id: string;
}): Promise<ActionResult<AssistantRuntimeConfig>> {
  const guard = await guardSetupManage();
  if (!guard.ok) return guard.result;
  if (typeof input?.id !== "string" || input.id.trim().length === 0) {
    return inputError("Falta el identificador de la versión a duplicar.");
  }
  try {
    const value = await duplicateAssistantRuntimeConfig(input.id);
    revalidatePath("/setup/agentes/general");
    return { ok: true, value };
  } catch (err: unknown) {
    return errorFromCaught(err);
  }
}

// ---------------------------------------------------------------------------
// Modal-backed reads (no revalidation — transient output)
// ---------------------------------------------------------------------------

export async function previewAssistantRuntimeConfigAction(
  input: PreviewAssistantRuntimeConfigInput,
): Promise<ActionResult<AssistantPreviewResponse>> {
  const guard = await guardSetupManage();
  if (!guard.ok) return guard.result;
  if (typeof input?.id !== "string" || input.id.trim().length === 0) {
    return inputError("Falta el identificador de la versión.");
  }
  try {
    const value = await previewAssistantRuntimeConfig({
      id: input.id,
      session: input.session ?? {},
    });
    return { ok: true, value };
  } catch (err: unknown) {
    return errorFromCaught(err);
  }
}

export async function chatTestAssistantRuntimeConfigAction(
  input: ChatTestAssistantRuntimeConfigInput,
): Promise<ActionResult<AssistantChatTestResponse>> {
  const guard = await guardSetupManage();
  if (!guard.ok) return guard.result;
  if (typeof input?.id !== "string" || input.id.trim().length === 0) {
    return inputError("Falta el identificador de la versión.");
  }
  if (typeof input?.message !== "string" || input.message.trim().length === 0) {
    return inputError("Escribí un mensaje para probar el agente.");
  }
  try {
    const value = await chatTestAssistantRuntimeConfig({
      id: input.id,
      session: input.session ?? {},
      message: input.message,
    });
    return { ok: true, value };
  } catch (err: unknown) {
    return errorFromCaught(err);
  }
}

/**
 * Real-flow chat test action. Same input shape as chatTestAssistantRuntimeConfigAction
 * but hits the new `/chat-test-real` endpoint (uses the published config and
 * the production gateway). Returns 404 CONFIG_NOT_PUBLISHED if the bot has no
 * published row at test time.
 */
export async function chatTestRealAssistantRuntimeConfigAction(
  input: ChatTestAssistantRuntimeConfigInput,
): Promise<ActionResult<AssistantChatTestRealResponse>> {
  const guard = await guardSetupManage();
  if (!guard.ok) return guard.result;
  if (typeof input?.id !== "string" || input.id.trim().length === 0) {
    return inputError("Falta el identificador de la versión.");
  }
  if (typeof input?.message !== "string" || input.message.trim().length === 0) {
    return inputError("Escribí un mensaje para probar el agente.");
  }
  try {
    const value = await chatTestRealAssistantRuntimeConfig({
      id: input.id,
      session: input.session ?? {},
      message: input.message,
    });
    return { ok: true, value };
  } catch (err: unknown) {
    return errorFromCaught(err);
  }
}
