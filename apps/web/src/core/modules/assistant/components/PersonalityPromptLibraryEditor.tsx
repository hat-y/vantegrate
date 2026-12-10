"use client";

import {
  mergePersonalityLibrary,
  PERSONALITY_FRAGMENT_MAX,
} from "@/core/modules/assistant/lib/personalityPromptLibrary";
import type {
  AssistantConfig,
  BaseStyle,
  TraitPole,
} from "@/core/types/assistantRuntime";
import {
  BASE_STYLE_LABELS,
  BASE_STYLE_OPTIONS,
} from "@/core/types/assistantRuntime";

const TEXTAREA_CLASS =
  "mt-1 w-full text-sm font-mono leading-relaxed rounded-lg border border-border-subtle bg-surface-alt p-3 text-text-main placeholder:text-text-muted focus:outline-none focus:ring-2 focus:ring-primary focus:border-primary resize-y disabled:opacity-60 disabled:cursor-not-allowed";

const DETAILS_CLASS = "rounded-lg border border-border-subtle bg-surface-alt";

const TRAIT_GROUPS: {
  key: "warmth" | "enthusiasm" | "listsAndHeadings" | "emoji";
  label: string;
}[] = [
  { key: "warmth", label: "Amable" },
  { key: "enthusiasm", label: "Entusiasta" },
  { key: "listsAndHeadings", label: "Encabezados y listas" },
  { key: "emoji", label: "Emoji" },
];

const TRAIT_POLES: { level: TraitPole; label: string }[] = [
  { level: "más", label: "Más" },
  { level: "menos", label: "Menos" },
];

export default function PersonalityPromptLibraryEditor({
  value,
  onChange,
  editable,
  disabled = false,
}: {
  value: AssistantConfig;
  onChange: (next: AssistantConfig) => void;
  editable: boolean;
  disabled?: boolean;
}): React.ReactElement {
  const library = mergePersonalityLibrary(value.promptLibrary);
  const hasOverride = Boolean(value.promptLibrary);

  function commit(next: typeof library): void {
    onChange({ ...value, promptLibrary: next });
  }

  function resetToDefaults(): void {
    const { promptLibrary: _removed, ...rest } = value;
    onChange(rest);
  }

  return (
    <section className="bg-surface border border-border-subtle rounded-xl p-4 space-y-3">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="text-xs font-semibold text-text-main">
            Textos de los estilos
          </h3>
          <p className="mt-1 text-xs text-text-muted max-w-prose">
            Se pegan al system prompt según los diales. La consola de chat no
            los edita.
          </p>
        </div>
        {editable && hasOverride ? (
          <button
            type="button"
            onClick={resetToDefaults}
            disabled={disabled}
            className="shrink-0 px-3 py-1.5 text-xs font-semibold rounded-lg border border-border-subtle bg-surface text-text-main hover:bg-surface-alt disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
          >
            Volver a defaults
          </button>
        ) : null}
      </div>

      <details className={DETAILS_CLASS}>
        <summary className="cursor-pointer select-none px-3 py-2 text-xs font-semibold text-text-main">
          Estilos base
        </summary>
        <div className="space-y-3 px-3 pb-3">
          {BASE_STYLE_OPTIONS.map((style: BaseStyle) => (
            <label
              key={style}
              htmlFor={`personality-fragment-base-${style}`}
              className="block"
            >
              <span className="block text-xs font-semibold text-text-main">
                {BASE_STYLE_LABELS[style]}
              </span>
              <textarea
                id={`personality-fragment-base-${style}`}
                value={library.baseStyles[style]}
                readOnly={!editable}
                disabled={disabled}
                required={editable}
                maxLength={PERSONALITY_FRAGMENT_MAX}
                rows={4}
                onChange={(event) =>
                  commit({
                    ...library,
                    baseStyles: {
                      ...library.baseStyles,
                      [style]: event.target.value,
                    },
                  })
                }
                className={TEXTAREA_CLASS}
              />
            </label>
          ))}
        </div>
      </details>

      {TRAIT_GROUPS.map((group) => (
        <details key={group.key} className={DETAILS_CLASS}>
          <summary className="cursor-pointer select-none px-3 py-2 text-xs font-semibold text-text-main">
            {group.label}
          </summary>
          <div className="space-y-3 px-3 pb-3">
            {TRAIT_POLES.map((pole) => (
              <label
                key={pole.level}
                htmlFor={`personality-fragment-${group.key}-${pole.level}`}
                className="block"
              >
                <span className="block text-xs font-semibold text-text-main">
                  {pole.label}
                </span>
                <textarea
                  id={`personality-fragment-${group.key}-${pole.level}`}
                  value={library[group.key][pole.level]}
                  readOnly={!editable}
                  disabled={disabled}
                  required={editable}
                  maxLength={PERSONALITY_FRAGMENT_MAX}
                  rows={3}
                  onChange={(event) =>
                    commit({
                      ...library,
                      [group.key]: {
                        ...library[group.key],
                        [pole.level]: event.target.value,
                      },
                    })
                  }
                  className={TEXTAREA_CLASS}
                />
              </label>
            ))}
          </div>
        </details>
      ))}

      {!hasOverride && editable ? (
        <p className="text-[11px] text-text-muted">
          Estás viendo los defaults del producto. El primer cambio queda
          guardado en este agente.
        </p>
      ) : null}
    </section>
  );
}
