// ---------------------------------------------------------------------------
// src/core/modules/assistant/lib/assistantRuntimeTarget.ts
//
// Server-only resolver that turns env vars into the (tenantId, botId) pair
// the assistant-runtime module operates on.
//
// Per the orchestrator decision (first slice is one deployment-bound agent):
//   - tenantId / botId MUST come from the server environment. NEVER from the
//     browser, URL, form, or action arguments.
//   - Both vars are required. When either is missing or empty, the resolver
//     throws a typed `AssistantRuntimeConfigError` so the page can render a
//     recoverable configuration error instead of crashing.
//
// The two vars:
//   ASSISTANT_RUNTIME_TENANT_ID — e.g. "bravik"
//   ASSISTANT_RUNTIME_BOT_ID    — e.g. "bravik-web"
//
// We do NOT use server-side defaults. A misconfigured deploy MUST surface
// a visible error rather than silently fall back to a placeholder.
// ---------------------------------------------------------------------------

import 'server-only';

export const ASSISTANT_RUNTIME_TENANT_ID_ENV = 'ASSISTANT_RUNTIME_TENANT_ID';
export const ASSISTANT_RUNTIME_BOT_ID_ENV = 'ASSISTANT_RUNTIME_BOT_ID';

/**
 * Typed configuration error. Distinct from the backend's `AssistantRuntimeError`
 * because this one fires before any HTTP call — when the server itself is
 * missing required env vars.
 */
export class AssistantRuntimeConfigError extends Error {
  readonly code = 'CONFIGURATION_ERROR' as const;
  readonly statusCode = 500 as const;

  constructor(message: string) {
    super(message);
    this.name = 'AssistantRuntimeConfigError';
  }
}

export interface AssistantRuntimeTarget {
  readonly tenantId: string;
  readonly botId: string;
}

export type AssistantRuntimeEnv = Readonly<{
  [ASSISTANT_RUNTIME_TENANT_ID_ENV]?: string | undefined;
  [ASSISTANT_RUNTIME_BOT_ID_ENV]?: string | undefined;
}>;

/**
 * Pure resolver used by `resolveAssistantRuntimeTarget` and by tests.
 * Trims whitespace; rejects empty values.
 */
export function resolveAssistantRuntimeTargetFromEnv(
  env: AssistantRuntimeEnv,
): AssistantRuntimeTarget {
  const rawTenant = env[ASSISTANT_RUNTIME_TENANT_ID_ENV];
  const rawBot = env[ASSISTANT_RUNTIME_BOT_ID_ENV];

  const tenantId = typeof rawTenant === 'string' ? rawTenant.trim() : '';
  const botId = typeof rawBot === 'string' ? rawBot.trim() : '';

  const missing: string[] = [];
  if (!tenantId) missing.push(ASSISTANT_RUNTIME_TENANT_ID_ENV);
  if (!botId) missing.push(ASSISTANT_RUNTIME_BOT_ID_ENV);
  if (missing.length > 0) {
    throw new AssistantRuntimeConfigError(
      `Configuración incompleta del servidor: falta ${missing.join(' y ')}. ` +
        `Definí estas variables de entorno para habilitar el asistente del chat.`,
    );
  }

  return { tenantId, botId };
}

/**
 * Production entry point. Reads the env from `process.env` and applies the
 * same trim + presence rules as the pure resolver.
 */
export function resolveAssistantRuntimeTarget(): AssistantRuntimeTarget {
  return resolveAssistantRuntimeTargetFromEnv({
    [ASSISTANT_RUNTIME_TENANT_ID_ENV]: process.env[ASSISTANT_RUNTIME_TENANT_ID_ENV],
    [ASSISTANT_RUNTIME_BOT_ID_ENV]: process.env[ASSISTANT_RUNTIME_BOT_ID_ENV],
  });
}
