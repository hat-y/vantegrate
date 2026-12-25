// ---------------------------------------------------------------------------
// src/core/modules/assistant/lib/assistantRuntimeClient.ts
//
// Server-only client built on top of `backServerFetch`. Wraps the
// assistant-runtime-configs HTTP API of bravik-back
// (src/modules/assistant-runtime/assistant-runtime.routes.ts).
//
// Conventions:
//   - Paths are passed to backServerFetch WITHOUT the leading `/api`; that
//     helper appends it. e.g. `/assistant-runtime-configs/:id`.
//   - Errors are decoded into `AssistantRuntimeError` so callers can
//     discriminate by code.
//   - tenantId / botId are read exclusively from `resolveAssistantRuntimeTarget`.
//     No method accepts them as an argument.
// ---------------------------------------------------------------------------

import "server-only";
import { backServerFetchLegacy as backServerFetch } from "@/core/lib/backServerFetch";
import {
  AssistantRuntimeError,
  type AssistantChatSession,
  type AssistantChatTestRealResponse,
  type AssistantChatTestResponse,
  type AssistantConfigStatus,
  type AssistantPreviewResponse,
  type AssistantRuntimeConfig,
  type AssistantRuntimeConfigListEnvelope,
} from "@/core/types/assistantRuntime";
import { BackendError } from "@/core/lib/errors/userError";
import type { ChatAssistantDto, UpdateChatAssistantRequest } from "@vantegrate/api-types";
import { resolveAssistantRuntimeTarget } from "./assistantRuntimeTarget";

// ---------------------------------------------------------------------------
// Internal: decode failed backend calls into AssistantRuntimeError
// ---------------------------------------------------------------------------

function decodeError(err: unknown): unknown {
  if (!(err instanceof BackendError) || !err.body) return err;
  return new AssistantRuntimeError(
    err.status,
    err.code ?? "UNKNOWN_ERROR",
    err.message,
    err.body.issues,
  );
}

async function unwrap<T>(promise: Promise<T>): Promise<T> {
  try {
    return await promise;
  } catch (err) {
    throw decodeError(err);
  }
}

// ---------------------------------------------------------------------------
// Read paths
// ---------------------------------------------------------------------------

export async function listAssistantRuntimeConfigs(): Promise<AssistantRuntimeConfigListEnvelope> {
  const { tenantId, botId } = resolveAssistantRuntimeTarget();
  const qs = `?tenantId=${encodeURIComponent(tenantId)}&botId=${encodeURIComponent(botId)}`;
  return unwrap(
    backServerFetch<AssistantRuntimeConfigListEnvelope>(
      `/assistant-runtime-configs${qs}`,
    ),
  );
}

export async function getAssistantRuntimeConfig(
  id: string,
): Promise<AssistantRuntimeConfig> {
  return unwrap(
    backServerFetch<AssistantRuntimeConfig>(`/assistant-runtime-configs/${id}`),
  );
}

/** Who the assistant is in the company (not tied to one assistant). */
export async function getChatAssistant(): Promise<ChatAssistantDto> {
  return unwrap(
    backServerFetch<ChatAssistantDto>("/assistant-runtime-configs/chat-assistant"),
  );
}

export async function updateChatAssistant(
  input: UpdateChatAssistantRequest,
): Promise<ChatAssistantDto> {
  return unwrap(
    backServerFetch<ChatAssistantDto>("/assistant-runtime-configs/chat-assistant", {
      method: "PUT",
      body: JSON.stringify(input),
    }),
  );
}

// ---------------------------------------------------------------------------
// Mutation paths
// ---------------------------------------------------------------------------

export interface PatchAssistantRuntimeConfigInput {
  id: string;
  /** At least one of templateMarkdown / assistantConfig must be present. */
  templateMarkdown?: string;
  assistantConfig?: import("@/core/types/assistantRuntime").AssistantConfig;
}

export async function patchAssistantRuntimeConfig(
  input: PatchAssistantRuntimeConfigInput,
): Promise<AssistantRuntimeConfig> {
  const body: Record<string, unknown> = {};
  if (input.templateMarkdown !== undefined)
    body.templateMarkdown = input.templateMarkdown;
  if (input.assistantConfig !== undefined)
    body.assistantConfig = input.assistantConfig;
  return unwrap(
    backServerFetch<AssistantRuntimeConfig>(
      `/assistant-runtime-configs/${input.id}`,
      { method: "PATCH", body: JSON.stringify(body) },
    ),
  );
}

export interface PreviewAssistantRuntimeConfigInput {
  id: string;
  /** Representative session values used by the server's render engine. */
  session?: AssistantChatSession;
}

export async function previewAssistantRuntimeConfig(
  input: PreviewAssistantRuntimeConfigInput,
): Promise<AssistantPreviewResponse> {
  return unwrap(
    backServerFetch<AssistantPreviewResponse>(
      `/assistant-runtime-configs/${input.id}/preview`,
      {
        method: "POST",
        body: JSON.stringify({ session: input.session ?? {} }),
      },
    ),
  );
}

export interface ChatTestAssistantRuntimeConfigInput {
  id: string;
  session?: AssistantChatSession;
  message: string;
}

export async function chatTestAssistantRuntimeConfig(
  input: ChatTestAssistantRuntimeConfigInput,
): Promise<AssistantChatTestResponse> {
  return unwrap(
    backServerFetch<AssistantChatTestResponse>(
      `/assistant-runtime-configs/${input.id}/chat-test`,
      {
        method: "POST",
        body: JSON.stringify({
          session: input.session ?? {},
          message: input.message,
        }),
      },
    ),
  );
}

/**
 * Real-flow chat test (POST /:id/chat-test-real). Uses the PUBLISHED config
 * for the draft's (tenant, bot) and runs the message through the production
 * gateway (sendChatMessageViaN8n). Returns the synthetic `arc-test-<id>-<uuid>`
 * sessionId for operational filtering. Requires the bot to have a published
 * config; otherwise the backend returns 404 CONFIG_NOT_PUBLISHED.
 */
export async function chatTestRealAssistantRuntimeConfig(
  input: ChatTestAssistantRuntimeConfigInput,
): Promise<AssistantChatTestRealResponse> {
  return unwrap(
    backServerFetch<AssistantChatTestRealResponse>(
      `/assistant-runtime-configs/${input.id}/chat-test-real`,
      {
        method: "POST",
        body: JSON.stringify({
          session: input.session ?? {},
          message: input.message,
        }),
      },
    ),
  );
}

export interface PublishAssistantRuntimeResult {
  configId: string;
  previousPublishedId: string | null;
  status: "published";
}

export async function publishAssistantRuntimeConfig(
  id: string,
): Promise<PublishAssistantRuntimeResult> {
  return unwrap(
    backServerFetch<PublishAssistantRuntimeResult>(
      `/assistant-runtime-configs/${id}/publish`,
      { method: "POST" },
    ),
  );
}

export async function archiveAssistantRuntimeConfig(
  id: string,
): Promise<AssistantRuntimeConfig> {
  return unwrap(
    backServerFetch<AssistantRuntimeConfig>(
      `/assistant-runtime-configs/${id}/archive`,
      { method: "POST" },
    ),
  );
}

/**
 * Duplicate a config into a new draft. Per the backend schema
 * (duplicateBodySchema), the sourceConfigId MUST appear in the body even
 * though the path already carries it. We always send both.
 */
export async function duplicateAssistantRuntimeConfig(
  sourceConfigId: string,
): Promise<AssistantRuntimeConfig> {
  return unwrap(
    backServerFetch<AssistantRuntimeConfig>(
      `/assistant-runtime-configs/${sourceConfigId}/duplicate`,
      {
        method: "POST",
        body: JSON.stringify({ sourceConfigId }),
      },
    ),
  );
}

/**
 * Chat Console personality apply. Updates the live published row's
 * assistantConfig (duplicate → patch → publish on the backend). tenantId /
 * botId come from env, never from the caller.
 */
export async function applyPublishedAssistantPersonality(
  assistantConfig: import("@/core/types/assistantRuntime").AssistantConfig,
): Promise<AssistantRuntimeConfig> {
  const { tenantId, botId } = resolveAssistantRuntimeTarget();
  const qs = `?tenantId=${encodeURIComponent(tenantId)}&botId=${encodeURIComponent(botId)}`;
  return unwrap(
    backServerFetch<AssistantRuntimeConfig>(
      `/assistant-runtime-configs/published/personality${qs}`,
      {
        method: "POST",
        body: JSON.stringify({ assistantConfig }),
      },
    ),
  );
}

// ---------------------------------------------------------------------------
// Type re-exports
// ---------------------------------------------------------------------------

export type {
  AssistantChatSession,
  AssistantChatTestRealResponse,
  AssistantChatTestResponse,
  AssistantConfigStatus,
  AssistantPreviewResponse,
  AssistantRuntimeConfig,
  AssistantRuntimeConfigListEnvelope,
};
