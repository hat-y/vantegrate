"use server";

// ---------------------------------------------------------------------------
// Chat Console personality actions. Distinct from assistantRuntimeActions:
// those stay admin-only (Setup draft/publish). These gate on
// setup:manage so client operators can change live identity/tone
// without opening Setup.
//
// tenantId / botId never come from the caller — resolveAssistantRuntimeTarget
// reads them from env inside the client module.
// ---------------------------------------------------------------------------

import { safeFieldDetail, userMessage } from "@/core/lib/errors/userError";
import "server-only";
import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import { hasAdminClaims, verifyToken } from "@/core/auth/jwt";
import { fetchEffectiveGrants } from "@/core/lib/permissions/fetchEffectiveGrants";
import {
  applyPublishedAssistantPersonality,
  listAssistantRuntimeConfigs,
} from "@/core/modules/assistant/lib/assistantRuntimeClient";
import { AssistantRuntimeConfigError } from "@/core/modules/assistant/lib/assistantRuntimeTarget";
import {
  AssistantRuntimeError,
  type ActionResult,
  type ActionValidationIssue,
  type AssistantConfig,
  type AssistantRuntimeConfig,
} from "@/core/types/assistantRuntime";

const CONFIGURE_AGENT_GRANT = "setup:manage";

async function requireConfigureAgent(): Promise<
  { ok: true } | { ok: false; result: ActionResult<never> }
> {
  const cookieStore = await cookies();
  const token = cookieStore.get("vantegrate_session")?.value;
  if (!token) {
    return {
      ok: false,
      result: { ok: false, error: "Sesión requerida.", code: "UNAUTHORIZED" },
    };
  }
  const claims = verifyToken(token);
  if (!claims) {
    return {
      ok: false,
      result: { ok: false, error: "Sesión inválida.", code: "UNAUTHORIZED" },
    };
  }
  if (hasAdminClaims(claims)) return { ok: true };

  try {
    const grants = await fetchEffectiveGrants(`vantegrate_session=${token}`);
    if (grants.includes(CONFIGURE_AGENT_GRANT)) {
      return { ok: true };
    }
    return {
      ok: false,
      result: {
        ok: false,
        error: "No tenés permisos para cambiar la personalidad del agente.",
        code: "FORBIDDEN",
      },
    };
  } catch {
    return {
      ok: false,
      result: {
        ok: false,
        error: "No se pudieron verificar permisos.",
        code: "UPSTREAM_ERROR",
      },
    };
  }
}

function errorFromCaught(err: unknown): ActionResult<never> {
  if (err instanceof AssistantRuntimeConfigError) {
    return {
      ok: false,
      error: "La personalidad del agente no está configurada.",
      code: err.code,
    };
  }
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
    return {
      ok: false,
      error: "No se pudo cambiar la personalidad del agente.",
      code: "INTERNAL_ERROR",
    };
  }
  return { ok: false, error: "Acción no completada.", code: "INTERNAL_ERROR" };
}

export async function getPublishedAssistantPersonalityAction(): Promise<
  ActionResult<{ assistantConfig: AssistantConfig; version: number } | null>
> {
  const guard = await requireConfigureAgent();
  if (!guard.ok) return guard.result;
  try {
    const envelope = await listAssistantRuntimeConfigs();
    const published = envelope.items.find((row) => row.status === "published");
    if (!published) return { ok: true, value: null };
    return {
      ok: true,
      value: {
        assistantConfig: published.assistantConfig,
        version: published.version,
      },
    };
  } catch (err: unknown) {
    return errorFromCaught(err);
  }
}

export async function applyAssistantPersonalityAction(
  assistantConfig: AssistantConfig,
): Promise<ActionResult<AssistantRuntimeConfig>> {
  const guard = await requireConfigureAgent();
  if (!guard.ok) return guard.result;
  if (!assistantConfig || typeof assistantConfig !== "object") {
    return {
      ok: false,
      error: "Falta la configuración del asistente.",
      code: "VALIDATION_ERROR",
    };
  }
  try {
    const value = await applyPublishedAssistantPersonality(assistantConfig);
    revalidatePath("/setup/agentes/general");
    revalidatePath("/sellium/chat-console");
    return { ok: true, value };
  } catch (err: unknown) {
    return errorFromCaught(err);
  }
}
