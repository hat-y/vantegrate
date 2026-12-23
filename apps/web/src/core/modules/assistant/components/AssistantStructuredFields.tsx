'use client';

// AssistantStructuredFields — the operator-facing editor for the closed
// `assistantConfig` shape (REQ-ARC-006). Identity + communication +
// conversation + commercial. No model / temperature / top-p fields exist.
//
// Inputs and labels are Spanish, matching the existing UI copy. Every input
// calls `onChange(next)` so the parent owns a single nested draft; this
// component never mutates state itself.
//
// HTML constraints mirror the backend's Zod validator
// (bravik-back assistant-runtime.schema.ts):
//   - identity.name: required, max 100 chars
//   - identity.role: required, max 200 chars
//   - commercial.primaryCta: required, max 500 chars
// Voice uses baseStyle + trait dials. Selects remain closed enums except
// regionalStyle (free text + presets).

import PersonalityVoiceFields from '@/core/modules/assistant/components/PersonalityVoiceFields';
import RegionalStyleField from '@/core/modules/assistant/components/RegionalStyleField';
import type { AssistantConfig } from '@/core/types/assistantRuntime';
import {
  ASK_NAME_POLICY_LABELS,
  ASK_NAME_POLICY_OPTIONS,
  BASE_STYLE_LABELS,
  LANGUAGE_LABELS,
  LANGUAGE_OPTIONS,
  regionalStyleLabel,
  TECHNICAL_LEVEL_LABELS,
  TECHNICAL_LEVEL_OPTIONS,
  TRAIT_LEVEL_LABELS,
} from '@/core/types/assistantRuntime';
import { setupInput } from '@/core/setup/components/ui/controls';

export interface AssistantStructuredFieldsProps {
  value: AssistantConfig;
  onChange: (next: AssistantConfig) => void;
  /** When false, every input renders as a read-only summary. */
  editable: boolean;
  /**
   * When true, every input renders as a read-only input (no edits possible).
   * Used to freeze the form while a lifecycle action is in flight, without
   * changing the visible read-only styling used for non-draft rows.
   */
  disabled?: boolean;
  /** Section heading. Pass null to hide (drawer already has a title). */
  heading?: string | null;
  /** Renders only the fields of one theme; all of them when omitted. */
  group?: 'identity' | 'voice' | 'conversation';
}

const SELECT_CLASS = setupInput;
const INPUT_CLASS = setupInput;

function FieldRow({
  id,
  label,
  children,
}: {
  id: string;
  label: string;
  children: React.ReactNode;
}): React.ReactElement {
  return (
    <label htmlFor={id} className="block">
      <span className="block text-xs font-semibold text-text-main">{label}</span>
      <div className="mt-1">{children}</div>
    </label>
  );
}

function ReadOnlyValue({ label, value }: { label: string; value: string }): React.ReactElement {
  return (
    <div>
      <p className="text-xs font-semibold text-text-main">{label}</p>
      <p className="mt-1 text-sm text-text-muted">{value || '—'}</p>
    </div>
  );
}

export default function AssistantStructuredFields({
  value,
  onChange,
  editable,
  disabled = false,
  heading = "Configuración del asistente",
  group,
}: AssistantStructuredFieldsProps): React.ReactElement {
  const update = (mutator: (next: AssistantConfig) => AssistantConfig): void => {
    onChange(mutator(value));
  };

  // While a lifecycle request is in flight we freeze every input without
  // changing the visible read-only styling. `editable` still wins on
  // non-draft rows (true read-only summary) and on non-editable views.
  const freeze = !editable || disabled;
  const shows = (own: NonNullable<typeof group>) => !group || group === own;

  if (!editable) {
    return (
      <section className="space-y-4">
        {heading ? (
          <h3 className="text-xs font-semibold uppercase tracking-wide text-text-muted">
            {heading}
          </h3>
        ) : null}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          {shows('identity') ? (
            <>
            <ReadOnlyValue label="Nombre del agente" value={value.identity.name} />
            <ReadOnlyValue label="Rol del agente" value={value.identity.role} />
            <ReadOnlyValue label="Idioma" value={LANGUAGE_LABELS[value.communication.language]} />
            </>
          ) : null}
          {shows('voice') ? (
            <>
            <ReadOnlyValue
              label="Estilo y tono base"
              value={
                value.communication.baseStyle
                  ? BASE_STYLE_LABELS[value.communication.baseStyle]
                  : '—'
              }
            />
            <ReadOnlyValue
              label="Amable"
              value={TRAIT_LEVEL_LABELS[value.communication.warmth ?? 'predeterminado']}
            />
            <ReadOnlyValue
              label="Entusiasta"
              value={
                TRAIT_LEVEL_LABELS[value.communication.enthusiasm ?? 'predeterminado']
              }
            />
            <ReadOnlyValue
              label="Encabezados y listas"
              value={
                TRAIT_LEVEL_LABELS[
                  value.communication.listsAndHeadings ?? 'predeterminado'
                ]
              }
            />
            <ReadOnlyValue
              label="Emoji"
              value={
                TRAIT_LEVEL_LABELS[value.communication.emojiLevel ?? 'predeterminado']
              }
            />
            <ReadOnlyValue
              label="Estilo regional"
              value={regionalStyleLabel(value.communication.regionalStyle)}
            />
            <ReadOnlyValue
              label="Nivel técnico"
              value={TECHNICAL_LEVEL_LABELS[value.communication.technicalLevel]}
            />
            </>
          ) : null}
          {shows('conversation') ? (
            <>
            <ReadOnlyValue
              label="Pedir nombre"
              value={ASK_NAME_POLICY_LABELS[value.conversation.askNamePolicy]}
            />
            <ReadOnlyValue label="Llamada a la acción" value={value.commercial.primaryCta} />
            </>
          ) : null}
        </div>
      </section>
    );
  }

  return (
    <section className="space-y-4" aria-busy={freeze || undefined}>
      {heading ? (
        <h3 className="text-xs font-semibold uppercase tracking-wide text-text-muted">
          {heading}
        </h3>
      ) : null}

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        {shows('identity') ? (
          <>
          <FieldRow id="assistant-identity-name" label="Nombre del agente">
            <input
              id="assistant-identity-name"
              type="text"
              value={value.identity.name}
              required
              maxLength={100}
              disabled={freeze}
              onChange={(event) =>
                update((next) => ({
                  ...next,
                  identity: { ...next.identity, name: event.target.value },
                }))
              }
              placeholder="Nombre del asistente"
              className={INPUT_CLASS}
            />
          </FieldRow>

          <FieldRow id="assistant-identity-role" label="Rol del agente">
            <input
              id="assistant-identity-role"
              type="text"
              value={value.identity.role}
              required
              maxLength={200}
              disabled={freeze}
              onChange={(event) =>
                update((next) => ({
                  ...next,
                  identity: { ...next.identity, role: event.target.value },
                }))
              }
              placeholder="Asistente comercial"
              className={INPUT_CLASS}
            />
          </FieldRow>

          <FieldRow id="assistant-communication-language" label="Idioma">
            <select
              id="assistant-communication-language"
              value={value.communication.language}
              disabled={freeze}
              onChange={(event) =>
                update((next) => ({
                  ...next,
                  communication: {
                    ...next.communication,
                    language: event.target.value as typeof value.communication.language,
                  },
                }))
              }
              className={SELECT_CLASS}
            >
              {LANGUAGE_OPTIONS.map((option) => (
                <option key={option} value={option}>
                  {LANGUAGE_LABELS[option]}
                </option>
              ))}
            </select>
          </FieldRow>

          </>
        ) : null}
        {shows('voice') ? (
          <>
          <PersonalityVoiceFields value={value} onChange={onChange} disabled={freeze} />

          <div className="sm:col-span-2">
            <RegionalStyleField
              id="assistant-communication-regional-style"
              label="Estilo regional"
              value={value.communication.regionalStyle}
              disabled={freeze}
              onChange={(regionalStyle) =>
                update((next) => ({
                  ...next,
                  communication: { ...next.communication, regionalStyle },
                }))
              }
            />
          </div>

          <FieldRow id="assistant-communication-technical-level" label="Nivel técnico">
            <select
              id="assistant-communication-technical-level"
              value={value.communication.technicalLevel}
              disabled={freeze}
              onChange={(event) =>
                update((next) => ({
                  ...next,
                  communication: {
                    ...next.communication,
                    technicalLevel:
                      event.target.value as typeof value.communication.technicalLevel,
                  },
                }))
              }
              className={SELECT_CLASS}
            >
              {TECHNICAL_LEVEL_OPTIONS.map((option) => (
                <option key={option} value={option}>
                  {TECHNICAL_LEVEL_LABELS[option]}
                </option>
              ))}
            </select>
          </FieldRow>

          </>
        ) : null}
        {shows('conversation') ? (
          <>
          <FieldRow id="assistant-conversation-ask-name-policy" label="Pedir nombre">
            <select
              id="assistant-conversation-ask-name-policy"
              value={value.conversation.askNamePolicy}
              disabled={freeze}
              onChange={(event) =>
                update((next) => ({
                  ...next,
                  conversation: {
                    askNamePolicy:
                      event.target.value as typeof value.conversation.askNamePolicy,
                  },
                }))
              }
              className={SELECT_CLASS}
            >
              {ASK_NAME_POLICY_OPTIONS.map((option) => (
                <option key={option} value={option}>
                  {ASK_NAME_POLICY_LABELS[option]}
                </option>
              ))}
            </select>
          </FieldRow>

          <FieldRow id="assistant-commercial-primary-cta" label="Llamada a la acción">
            <input
              id="assistant-commercial-primary-cta"
              type="text"
              value={value.commercial.primaryCta}
              required
              maxLength={500}
              disabled={freeze}
              onChange={(event) =>
                update((next) => ({
                  ...next,
                  commercial: { primaryCta: event.target.value },
                }))
              }
              placeholder="Conocé nuestros planes"
              className={INPUT_CLASS}
            />
          </FieldRow>
          </>
        ) : null}
      </div>
    </section>
  );
}
