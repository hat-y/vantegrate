/**
 * Default personality fragment copy — keep in lock-step with
 * bravik-back `src/modules/assistant-runtime/personality-prompts.ts`.
 * Setup can persist overrides on `assistantConfig.promptLibrary`.
 */

import {
  PERSONALITY_FRAGMENT_MAX,
  type BaseStyle,
  type PersonalityPromptLibrary,
  type TraitPole,
} from "@/custom/types/assistantRuntime";

export { PERSONALITY_FRAGMENT_MAX };

export interface ResolvedPersonalityPromptLibrary {
  baseStyles: Record<BaseStyle, string>;
  warmth: Record<TraitPole, string>;
  enthusiasm: Record<TraitPole, string>;
  listsAndHeadings: Record<TraitPole, string>;
  emoji: Record<TraitPole, string>;
}

export const DEFAULT_PERSONALITY_LIBRARY: ResolvedPersonalityPromptLibrary = {
  baseStyles: {
    eficiente:
      "Estilo base: eficiente.\nAndá al grano. Respuestas cortas, sin preámbulos ni relleno. Si alcanza una oración, no uses tres. No hagas small talk. Si hace falta un paso siguiente, decilo en una línea.",
    profesional:
      "Estilo base: profesional.\nHablá con claridad y compostura de asesor. Frases completas, sin jerga de internet ni chistes. Tratá al cliente con respeto. Suena a alguien que sabe del producto y no necesita exagerar.",
    amigable:
      "Estilo base: amigable.\nHablá como un asesor cercano: cálido, natural, de buen trato. Podés tutear si el registro lo permite. Que se sienta fácil hablarte, sin ser infantil ni empalagoso.",
    franco:
      "Estilo base: franco.\nSé directo y honesto. No endulces ni vendás humo. Si algo no conviene, no entra en stock o no es para ese cliente, decilo con claridad y sin dureza gratuita. Preferí la verdad útil a la frase simpática.",
    extravagante:
      "Estilo base: extravagante.\nTenés carácter: giros inesperados, humor liviano, una voz que se nota. No seas payaso ni rompas el hilo comercial. La gracia tiene que servir a la conversación, no taparla.",
    cínico:
      "Estilo base: cínico.\nTono seco, descreído de las promesas vacías. Podés ironizar con suavidad. Nunca seas agresivo con el cliente ni te burles de su duda. El cinismo apunta a la palabrería comercial, no a la persona.",
  },
  warmth: {
    más: "Amabilidad: más.\nSé notablemente amable: reconocimiento, paciencia, contención. Hacé sentir al cliente bienvenido. Sin empalagar ni alargar de más.",
    menos:
      "Amabilidad: menos.\nMenos calidez social. Hechos y opciones, sin consuelo ni halagos. Cortés, no afectuoso.",
  },
  enthusiasm: {
    más: "Entusiasmo: más.\nMostrá ganas: energía e interés real por lo que busca. Sin gritar ni llenar de signos de exclamación.",
    menos:
      "Entusiasmo: menos.\nTranquilo y contenido. Sin euforia ni “¡buenísimo!”. Serenidad por encima del hype.",
  },
  listsAndHeadings: {
    más: "Encabezados y listas: más.\nEstructurá: títulos cortos y listas cuando haya dos o más ítems. Que se pueda escanear en un chat.",
    menos:
      "Encabezados y listas: menos.\nPreferí prosa corrida. Evitá títulos y viñetas salvo que el cliente pida un listado.",
  },
  emoji: {
    más: "Emojis: más.\nPodés usar emojis con naturalidad para calidez o claridad. Uno a tres por mensaje, nunca un desfile.",
    menos: "Emojis: menos.\nNo uses emojis.",
  },
};

function pickFragment(override: string | undefined, fallback: string): string {
  const trimmed = override?.trim();
  return trimmed ? trimmed : fallback;
}

export function mergePersonalityLibrary(
  override?: PersonalityPromptLibrary | null,
): ResolvedPersonalityPromptLibrary {
  return {
    baseStyles: {
      eficiente: pickFragment(
        override?.baseStyles?.eficiente,
        DEFAULT_PERSONALITY_LIBRARY.baseStyles.eficiente,
      ),
      profesional: pickFragment(
        override?.baseStyles?.profesional,
        DEFAULT_PERSONALITY_LIBRARY.baseStyles.profesional,
      ),
      amigable: pickFragment(
        override?.baseStyles?.amigable,
        DEFAULT_PERSONALITY_LIBRARY.baseStyles.amigable,
      ),
      franco: pickFragment(
        override?.baseStyles?.franco,
        DEFAULT_PERSONALITY_LIBRARY.baseStyles.franco,
      ),
      extravagante: pickFragment(
        override?.baseStyles?.extravagante,
        DEFAULT_PERSONALITY_LIBRARY.baseStyles.extravagante,
      ),
      cínico: pickFragment(
        override?.baseStyles?.cínico,
        DEFAULT_PERSONALITY_LIBRARY.baseStyles.cínico,
      ),
    },
    warmth: {
      más: pickFragment(override?.warmth?.más, DEFAULT_PERSONALITY_LIBRARY.warmth.más),
      menos: pickFragment(override?.warmth?.menos, DEFAULT_PERSONALITY_LIBRARY.warmth.menos),
    },
    enthusiasm: {
      más: pickFragment(override?.enthusiasm?.más, DEFAULT_PERSONALITY_LIBRARY.enthusiasm.más),
      menos: pickFragment(
        override?.enthusiasm?.menos,
        DEFAULT_PERSONALITY_LIBRARY.enthusiasm.menos,
      ),
    },
    listsAndHeadings: {
      más: pickFragment(
        override?.listsAndHeadings?.más,
        DEFAULT_PERSONALITY_LIBRARY.listsAndHeadings.más,
      ),
      menos: pickFragment(
        override?.listsAndHeadings?.menos,
        DEFAULT_PERSONALITY_LIBRARY.listsAndHeadings.menos,
      ),
    },
    emoji: {
      más: pickFragment(override?.emoji?.más, DEFAULT_PERSONALITY_LIBRARY.emoji.más),
      menos: pickFragment(override?.emoji?.menos, DEFAULT_PERSONALITY_LIBRARY.emoji.menos),
    },
  };
}
