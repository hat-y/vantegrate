'use client';

import {
  REGIONAL_STYLE_MAX,
  REGIONAL_STYLE_PRESETS,
} from '@/custom/types/assistantRuntime';

const TEXTAREA_CLASS =
  'w-full text-sm rounded-lg border border-border-subtle bg-surface-alt p-2 text-text-main placeholder:text-text-muted focus:outline-none focus:ring-2 focus:ring-primary focus:border-primary disabled:opacity-60 disabled:cursor-not-allowed resize-y min-h-[4.5rem]';

export default function RegionalStyleField({
  id,
  label,
  value,
  disabled = false,
  onChange,
}: {
  id: string;
  label: string;
  value: string;
  disabled?: boolean;
  onChange: (next: string) => void;
}): React.ReactElement {
  return (
    <div>
      <label htmlFor={id} className="block text-xs font-semibold text-text-main">
        {label}
      </label>
      <textarea
        id={id}
        value={value}
        required
        maxLength={REGIONAL_STYLE_MAX}
        disabled={disabled}
        rows={3}
        onChange={(event) => onChange(event.target.value)}
        placeholder="Ej. argentino rioplatense, voseá y chamuyá con soltura."
        className={`${TEXTAREA_CLASS} mt-1`}
      />
      <p className="mt-1.5 text-[11px] leading-snug text-text-muted">
        El bot usa este texto en el prompt. Describe cómo habla, no solo el país.
      </p>
      <div className="mt-2 flex flex-wrap gap-1.5">
        {REGIONAL_STYLE_PRESETS.map((preset) => {
          const selected = value.trim() === preset.value || value.trim() === preset.id;
          return (
            <button
              key={preset.id}
              type="button"
              disabled={disabled}
              onClick={() => onChange(preset.value)}
              className={`px-2 py-1 text-[11px] font-semibold rounded-full border transition-colors disabled:opacity-60 disabled:cursor-not-allowed ${
                selected
                  ? 'border-primary bg-primary-soft text-primary'
                  : 'border-border-subtle text-text-muted hover:text-text-main hover:bg-surface-alt'
              }`}
            >
              {preset.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}
