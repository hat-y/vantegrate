// @vitest-environment jsdom

import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import PersonalityPromptLibraryEditor from "../PersonalityPromptLibraryEditor";
import { DEFAULT_PERSONALITY_LIBRARY } from "@/core/modules/assistant/lib/personalityPromptLibrary";
import { PERSONALITY_FRAGMENT_MAX } from "@/core/types/assistantRuntime";
import type { AssistantConfig } from "@/core/types/assistantRuntime";

function makeConfig(overrides: Partial<AssistantConfig> = {}): AssistantConfig {
  return {
    identity: { name: "Bravik", role: "Asistente comercial" },
    communication: {
      language: "es-AR",
      formality: "casual",
      regionalStyle: "neutro",
      verbosity: "breve",
      technicalLevel: "intermedio",
      emojiPolicy: "emojis mínimos",
      baseStyle: "amigable",
    },
    conversation: { askNamePolicy: "once_if_unknown" },
    commercial: { primaryCta: "Consultá" },
    ...overrides,
  };
}

beforeEach(() => {
  cleanup();
});

describe("PersonalityPromptLibraryEditor", () => {
  it("shows default copy and persists a full snapshot on first edit", () => {
    const onChange = vi.fn();
    const { container } = render(
      <PersonalityPromptLibraryEditor
        value={makeConfig()}
        onChange={onChange}
        editable
      />,
    );
    const summary = screen.getByText("Estilos base");
    fireEvent.click(summary);
    const textarea = container.querySelector(
      "#personality-fragment-base-amigable",
    ) as HTMLTextAreaElement | null;
    expect(textarea).not.toBeNull();
    expect(textarea!.value).toBe(DEFAULT_PERSONALITY_LIBRARY.baseStyles.amigable);
    expect(textarea!.maxLength).toBe(PERSONALITY_FRAGMENT_MAX);

    fireEvent.change(textarea!, { target: { value: "Hablá como un vecino." } });
    expect(onChange).toHaveBeenCalledTimes(1);
    const next = onChange.mock.calls[0][0] as AssistantConfig;
    expect(next.promptLibrary?.baseStyles?.amigable).toBe("Hablá como un vecino.");
    expect(next.promptLibrary?.baseStyles?.franco).toBe(
      DEFAULT_PERSONALITY_LIBRARY.baseStyles.franco,
    );
  });

  it("can restore code defaults after an override", () => {
    const onChange = vi.fn();
    render(
      <PersonalityPromptLibraryEditor
        value={makeConfig({
          promptLibrary: { baseStyles: { amigable: "Copia propia." } },
        })}
        onChange={onChange}
        editable
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Volver a defaults" }));
    const next = onChange.mock.calls[0][0] as AssistantConfig;
    expect(next.promptLibrary).toBeUndefined();
  });
});
