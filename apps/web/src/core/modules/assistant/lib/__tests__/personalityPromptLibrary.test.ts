import { describe, expect, it } from "vitest";

import {
  DEFAULT_PERSONALITY_LIBRARY,
  mergePersonalityLibrary,
} from "@/core/modules/assistant/lib/personalityPromptLibrary";

describe("mergePersonalityLibrary", () => {
  it("returns code defaults when no override is present", () => {
    expect(mergePersonalityLibrary()).toEqual(DEFAULT_PERSONALITY_LIBRARY);
    expect(mergePersonalityLibrary(null)).toEqual(DEFAULT_PERSONALITY_LIBRARY);
  });

  it("overrides only the fragments that were edited", () => {
    const merged = mergePersonalityLibrary({
      baseStyles: { amigable: "Hablá como un vecino de Palermo." },
      emoji: { menos: "Cero emojis, ni uno." },
    });
    expect(merged.baseStyles.amigable).toBe("Hablá como un vecino de Palermo.");
    expect(merged.baseStyles.franco).toBe(DEFAULT_PERSONALITY_LIBRARY.baseStyles.franco);
    expect(merged.emoji.menos).toBe("Cero emojis, ni uno.");
    expect(merged.emoji.más).toBe(DEFAULT_PERSONALITY_LIBRARY.emoji.más);
  });

  it("treats whitespace-only overrides as missing", () => {
    const merged = mergePersonalityLibrary({
      baseStyles: { amigable: "   " },
    });
    expect(merged.baseStyles.amigable).toBe(
      DEFAULT_PERSONALITY_LIBRARY.baseStyles.amigable,
    );
  });
});
