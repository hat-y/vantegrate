'use client';

/**
 * Client-facing personality editor for Chat Console.
 * Name, ChatGPT-style voice dials, and how it speaks.
 * Role stays in Setup; language, ask-name, and CTA stay on the published row.
 */

import PersonalityVoiceFields from '@/core/modules/assistant/components/PersonalityVoiceFields';
import RegionalStyleField from '@/core/modules/assistant/components/RegionalStyleField';
import type { AssistantConfig } from '@/core/types/assistantRuntime';

const INPUT_CLASS =
  'w-full text-sm rounded-lg border border-border-subtle bg-surface-alt p-2 text-text-main placeholder:text-text-muted focus:outline-none focus:ring-2 focus:ring-primary focus:border-primary disabled:opacity-60 disabled:cursor-not-allowed';

export default function AgentPersonalityFields({
  value,
  onChange,
  disabled = false,
}: {
  value: AssistantConfig;
  onChange: (next: AssistantConfig) => void;
  disabled?: boolean;
}): React.ReactElement {
  const update = (mutator: (next: AssistantConfig) => AssistantConfig): void => {
    onChange(mutator(value));
  };

  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4" aria-busy={disabled || undefined}>
      <label htmlFor="agent-personality-name" className="block sm:col-span-2">
        <span className="block text-xs font-semibold text-text-main">Nombre</span>
        <input
          id="agent-personality-name"
          type="text"
          value={value.identity.name}
          required
          maxLength={100}
          disabled={disabled}
          onChange={(event) =>
            update((next) => ({
              ...next,
              identity: { ...next.identity, name: event.target.value },
            }))
          }
          placeholder="Fran"
          className={`${INPUT_CLASS} mt-1`}
        />
      </label>

      <PersonalityVoiceFields value={value} onChange={onChange} disabled={disabled} />

      <div className="sm:col-span-2">
        <RegionalStyleField
          id="agent-personality-regional-style"
          label="Cómo habla"
          value={value.communication.regionalStyle}
          disabled={disabled}
          onChange={(regionalStyle) =>
            update((next) => ({
              ...next,
              communication: { ...next.communication, regionalStyle },
            }))
          }
        />
      </div>
    </div>
  );
}
