// ---------------------------------------------------------------------------
// src/custom/types/assistantRuntime.ts
//
// Hand-written TypeScript mirror of the bravik-back assistant-runtime-configs
// shapes (src/modules/assistant-runtime/assistant-runtime.schema.ts on
// feat/assistant-runtime-configs). Kept here as the single source of truth
// for the front; if the backend adds an enum value, it must be added here
// too (and vice-versa) so the UI stays in lock-step with the validator.
//
// Conventions:
//   - All shapes are plain data: serializable, no Date, no bigint. Server
//     actions strip to JSON-safe values before crossing the RSC boundary.
//   - String literal unions mirror the backend Zod enums exactly.
//   - Status / version / id follow the backend's envelope; see
//     `ConfigResponse` below.
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Enums (mirror assistant-runtime.schema.ts exactly)
// ---------------------------------------------------------------------------

export const LANGUAGE_OPTIONS = [
  "es-AR",
  "es-ES",
  "es-MX",
  "es-CL",
  "pt-BR",
  "en-US",
] as const;
export type Language = (typeof LANGUAGE_OPTIONS)[number];

export const FORMALITY_OPTIONS = [
  "casual",
  "cercano-profesional",
  "profesional",
  "técnico",
] as const;
export type Formality = (typeof FORMALITY_OPTIONS)[number];

export const REGIONAL_STYLE_OPTIONS = [
  "neutro",
  "rioplatense suave",
  "mexicano suave",
  "español peninsular",
] as const;
export type RegionalStylePreset = (typeof REGIONAL_STYLE_OPTIONS)[number];
/** Free-text voice/register. Presets are shortcuts, not a closed enum. */
export type RegionalStyle = string;
export const REGIONAL_STYLE_MAX = 400;

export const RIOPLATENSE_VOICE =
  "Argentino rioplatense: voseá, chamuyá con soltura, cercano y vivo, sin pasarte de vivo ni de lunfardo pesado.";

export const REGIONAL_STYLE_PRESETS: {
  id: RegionalStylePreset;
  label: string;
  value: string;
}[] = [
  {
    id: "neutro",
    label: "Neutro",
    value: "Neutro, claro, sin regionalismos marcados.",
  },
  {
    id: "rioplatense suave",
    label: "Rioplatense",
    value: RIOPLATENSE_VOICE,
  },
  {
    id: "mexicano suave",
    label: "Mexicano",
    value: "Mexicano suave: tuteá, cálido, sin mexicanismos fuertes.",
  },
  {
    id: "español peninsular",
    label: "Peninsular",
    value:
      "Español peninsular: tú o usted según el tono, sin vosotros salvo que encaje.",
  },
];

export const VERBOSITY_OPTIONS = ["muy breve", "breve", "explicativa"] as const;
export type Verbosity = (typeof VERBOSITY_OPTIONS)[number];

export const TECHNICAL_LEVEL_OPTIONS = [
  "básico",
  "intermedio",
  "especialista",
] as const;
export type TechnicalLevel = (typeof TECHNICAL_LEVEL_OPTIONS)[number];

export const EMOJI_POLICY_OPTIONS = [
  "sin emojis",
  "emojis mínimos",
  "emojis moderados",
] as const;
export type EmojiPolicy = (typeof EMOJI_POLICY_OPTIONS)[number];

export const BASE_STYLE_OPTIONS = [
  "eficiente",
  "profesional",
  "amigable",
  "franco",
  "extravagante",
  "cínico",
] as const;
export type BaseStyle = (typeof BASE_STYLE_OPTIONS)[number];

export const TRAIT_LEVEL_OPTIONS = ["más", "predeterminado", "menos"] as const;
export type TraitLevel = (typeof TRAIT_LEVEL_OPTIONS)[number];
/** UI order: less → default → more */
export const TRAIT_LEVEL_UI_ORDER = ["menos", "predeterminado", "más"] as const;

export const ASK_NAME_POLICY_OPTIONS = [
  "never",
  "once_if_unknown",
  "always",
] as const;
export type AskNamePolicy = (typeof ASK_NAME_POLICY_OPTIONS)[number];

export const STATUS_OPTIONS = ["draft", "published", "archived"] as const;
export type AssistantConfigStatus = (typeof STATUS_OPTIONS)[number];

// ---------------------------------------------------------------------------
// Assistant config — the closed shape the operator edits.
// ---------------------------------------------------------------------------

export interface AssistantIdentity {
  name: string;
  role: string;
}

export interface AssistantCommunication {
  language: Language;
  formality: Formality;
  regionalStyle: RegionalStyle;
  verbosity: Verbosity;
  technicalLevel: TechnicalLevel;
  emojiPolicy: EmojiPolicy;
  baseStyle?: BaseStyle;
  warmth?: TraitLevel;
  enthusiasm?: TraitLevel;
  listsAndHeadings?: TraitLevel;
  emojiLevel?: TraitLevel;
}

export interface AssistantConversation {
  askNamePolicy: AskNamePolicy;
}

export interface AssistantCommercial {
  primaryCta: string;
}

export type TraitPole = Exclude<TraitLevel, "predeterminado">;

/** Optional Setup override of personality fragment copy. Partial keys merge with code defaults. */
export interface PersonalityPromptLibrary {
  baseStyles?: Partial<Record<BaseStyle, string>>;
  warmth?: Partial<Record<TraitPole, string>>;
  enthusiasm?: Partial<Record<TraitPole, string>>;
  listsAndHeadings?: Partial<Record<TraitPole, string>>;
  emoji?: Partial<Record<TraitPole, string>>;
}

/**
 * The closed shape REQ-ARC-006 requires. New enum values require a future
 * amendment; this interface MUST NOT add model / temperature / top-p
 * fields. `communication.regionalStyle` is free text (presets are shortcuts).
 * `promptLibrary` is Setup-only fragment copy; Chat Console must preserve it.
 */
export interface AssistantConfig {
  identity: AssistantIdentity;
  communication: AssistantCommunication;
  conversation: AssistantConversation;
  commercial: AssistantCommercial;
  promptLibrary?: PersonalityPromptLibrary;
}

// ---------------------------------------------------------------------------
// Runtime config row — the persisted shape returned by the backend.
// ---------------------------------------------------------------------------

/** Maximum template length enforced by the backend (and mirrored client-side). */
export const TEMPLATE_MARKDOWN_MAX = 20_000;

/** Max length for a single personality fragment (mirrors bravik-back). */
export const PERSONALITY_FRAGMENT_MAX = 2000;

/** Minimum template length enforced by the backend (1..TEMPLATE_MARKDOWN_MAX). */
export const TEMPLATE_MARKDOWN_MIN = 1;

export interface AssistantRuntimeConfig {
  id: string;
  tenantId: string;
  botId: string;
  status: AssistantConfigStatus;
  /** Monotonically increasing per (tenantId, botId). Drafts start at 1. */
  version: number;
  templateMarkdown: string;
  assistantConfig: AssistantConfig;
  createdAt: string;
  updatedAt: string;
  publishedAt: string | null;
  createdBy: string | null;
  updatedBy: string | null;
  approvedBy: string | null;
}

export interface AssistantRuntimeConfigListEnvelope {
  items: AssistantRuntimeConfig[];
  count: number;
}

// ---------------------------------------------------------------------------
// Preview / chat-test response shapes.
// ---------------------------------------------------------------------------

export interface AssistantPreviewResponse {
  renderedPrompt: string;
  unrenderedPlaceholders: string[];
  charCount: number;
  versionOfTemplate: number;
}

export interface AssistantChatSession {
  displayName?: string;
  channel?: string;
  pageType?: string;
  pageUrl?: string;
  currentProductName?: string;
  // Allow extra fields the backend passes through (passthrough()).
  [extraField: string]: unknown;
}

export interface AssistantChatTestResponse {
  responseText: string;
  messages: unknown[];
  model?: string;
  renderedSystemPrompt?: string;
}

/**
 * Response shape for the real-flow chat test (POST /:id/chat-test-real).
 * Same fields as AssistantChatTestResponse plus sessionId and usedConfig.
 * The sessionId carries the `arc-test-<id>-<uuid>` prefix so test traffic
 * is filterable in chat_messages/console_messages.
 */
export interface AssistantChatTestRealResponse {
  responseText: string;
  messages: unknown[];
  model?: string;
  renderedSystemPrompt?: string;
  sessionId: string;
  usedConfig: "published";
}

// ---------------------------------------------------------------------------
// Server-action result envelope — used by `assistantRuntimeActions.ts` to
// return a discriminated outcome to the client without throwing across the
// RSC boundary. Lives in the types module (NOT in the `'use server'` file) so
// the actions module can keep its public surface limited to async Server
// Functions; re-exporting types from a top-level `'use server'` file makes
// Turbopack register them as Server References and crash with
// `ReferenceError: <name> is not defined` at module evaluation.
// ---------------------------------------------------------------------------

export interface ActionValidationIssue {
  path: string;
  message: string;
}

export type ActionResult<T = void> =
  | { ok: true; value: T }
  | {
      ok: false;
      error: string;
      code?: string;
      issues?: ActionValidationIssue[];
    };

// ---------------------------------------------------------------------------
// Error envelope — mirrors http/error-handler.ts on the backend.
// ---------------------------------------------------------------------------

export interface AssistantErrorEnvelope {
  statusCode: number;
  error: string;
  message: string;
  code: string;
  issues?: Array<{ path: string; message: string }>;
}

/**
 * Typed decoder over the backend error envelope. Mirrors `CustomObjectError`
 * for the assistant-runtime surface but does not depend on the custom-objects
 * module so the two domains stay independent.
 */
export class AssistantRuntimeError extends Error {
  readonly statusCode: number;
  readonly code: string;
  readonly issues?: unknown;

  constructor(
    statusCode: number,
    code: string,
    message: string,
    issues?: unknown,
  ) {
    super(message);
    this.name = "AssistantRuntimeError";
    this.statusCode = statusCode;
    this.code = code;
    this.issues = issues;
  }

  /** Factory: decode a raw backend envelope into a typed error. */
  static fromEnvelope(envelope: AssistantErrorEnvelope): AssistantRuntimeError {
    return new AssistantRuntimeError(
      envelope.statusCode,
      envelope.code,
      envelope.message,
      envelope.issues,
    );
  }
}

// ---------------------------------------------------------------------------
// UI display copy — Spanish labels for enum values. Kept here so the table
// rendering and the form <option>s can share one source of truth.
// ---------------------------------------------------------------------------

export const LANGUAGE_LABELS: Record<Language, string> = {
  "es-AR": "Español (Argentina)",
  "es-ES": "Español (España)",
  "es-MX": "Español (México)",
  "es-CL": "Español (Chile)",
  "pt-BR": "Portugués (Brasil)",
  "en-US": "Inglés (Estados Unidos)",
};

export const FORMALITY_LABELS: Record<Formality, string> = {
  casual: "Casual",
  "cercano-profesional": "Cercano-profesional",
  profesional: "Profesional",
  técnico: "Técnico",
};

export const REGIONAL_STYLE_LABELS: Record<RegionalStylePreset, string> = {
  neutro: "Neutro",
  "rioplatense suave": "Rioplatense suave",
  "mexicano suave": "Mexicano suave",
  "español peninsular": "Español peninsular",
};

export function regionalStyleLabel(value: string): string {
  const preset = REGIONAL_STYLE_PRESETS.find(
    (item) => item.value === value || item.id === value,
  );
  if (preset) return preset.label;
  return (
    (REGIONAL_STYLE_LABELS as Partial<Record<string, string>>)[value] ?? value
  );
}

export const VERBOSITY_LABELS: Record<Verbosity, string> = {
  "muy breve": "Muy breve",
  breve: "Breve",
  explicativa: "Explicativa",
};

export const TECHNICAL_LEVEL_LABELS: Record<TechnicalLevel, string> = {
  básico: "Básico",
  intermedio: "Intermedio",
  especialista: "Especialista",
};

export const BASE_STYLE_LABELS: Record<BaseStyle, string> = {
  eficiente: "Eficiente",
  profesional: "Profesional",
  amigable: "Amigable",
  franco: "Franco",
  extravagante: "Extravagante",
  cínico: "Cínico",
};

export const TRAIT_LEVEL_LABELS: Record<TraitLevel, string> = {
  más: "Más",
  predeterminado: "Predeterminado",
  menos: "Menos",
};

export const EMOJI_POLICY_LABELS: Record<EmojiPolicy, string> = {
  "sin emojis": "Sin emojis",
  "emojis mínimos": "Emojis mínimos",
  "emojis moderados": "Emojis moderados",
};

export const ASK_NAME_POLICY_LABELS: Record<AskNamePolicy, string> = {
  never: "Nunca",
  once_if_unknown: "Una vez si no se sabe",
  always: "Siempre",
};

export const STATUS_LABELS: Record<AssistantConfigStatus, string> = {
  draft: "Borrador",
  published: "Publicado",
  archived: "Archivado",
};
