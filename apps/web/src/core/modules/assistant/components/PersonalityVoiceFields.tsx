'use client';

import { withPersonalityDials } from '@/core/modules/assistant/components/assistantRuntimeHelpers';
import type { AssistantConfig, TraitLevel } from '@/core/types/assistantRuntime';
import {
  BASE_STYLE_LABELS,
  BASE_STYLE_OPTIONS,
  TRAIT_LEVEL_LABELS,
  TRAIT_LEVEL_UI_ORDER,
} from '@/core/types/assistantRuntime';

const SELECT_CLASS =
  'setup-select w-full text-sm leading-5 rounded-lg border border-border-subtle bg-surface-alt p-2 text-text-main max-sm:min-h-11 focus:outline-none focus:ring-2 focus:ring-primary focus:border-primary disabled:opacity-60 disabled:cursor-not-allowed';

const TRAIT_ROWS: { key: 'warmth' | 'enthusiasm' | 'listsAndHeadings' | 'emojiLevel'; label: string }[] =
  [
    { key: 'warmth', label: 'Amable' },
    { key: 'enthusiasm', label: 'Entusiasta' },
    { key: 'listsAndHeadings', label: 'Encabezados y listas' },
    { key: 'emojiLevel', label: 'Emoji' },
  ];

export default function PersonalityVoiceFields({
  value,
  onChange,
  disabled = false,
}: {
  value: AssistantConfig;
  onChange: (next: AssistantConfig) => void;
  disabled?: boolean;
}): React.ReactElement {
  const baseStyle = value.communication.baseStyle ?? 'amigable';
  const traitValue = (key: (typeof TRAIT_ROWS)[number]['key']): TraitLevel =>
    value.communication[key] ?? 'predeterminado';

  function patchCommunication(
    patch: Partial<AssistantConfig['communication']>,
  ): void {
    onChange(
      withPersonalityDials({
        ...value,
        communication: { ...value.communication, ...patch },
      }),
    );
  }

  return (
    <div className="sm:col-span-2 grid grid-cols-1 sm:grid-cols-2 gap-4">
      <label htmlFor="personality-base-style" className="block sm:col-span-2">
        <span className="block text-xs font-semibold text-text-main">
          Estilo y tono base
        </span>
        <select
          id="personality-base-style"
          value={baseStyle}
          disabled={disabled}
          onChange={(event) =>
            patchCommunication({
              baseStyle: event.target.value as typeof baseStyle,
            })
          }
          className={`${SELECT_CLASS} mt-1`}
        >
          {BASE_STYLE_OPTIONS.map((option) => (
            <option key={option} value={option}>
              {BASE_STYLE_LABELS[option]}
            </option>
          ))}
        </select>
      </label>

      {TRAIT_ROWS.map((row) => (
        <label key={row.key} htmlFor={`personality-trait-${row.key}`} className="block">
          <span className="block text-xs font-semibold text-text-main">{row.label}</span>
          <select
            id={`personality-trait-${row.key}`}
            value={traitValue(row.key)}
            disabled={disabled}
            onChange={(event) =>
              patchCommunication({
                [row.key]: event.target.value as TraitLevel,
              })
            }
            className={`${SELECT_CLASS} mt-1`}
          >
            {TRAIT_LEVEL_UI_ORDER.map((level) => (
              <option key={level} value={level}>
                {TRAIT_LEVEL_LABELS[level]}
              </option>
            ))}
          </select>
        </label>
      ))}
    </div>
  );
}
