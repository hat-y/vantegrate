import type { SetupSection } from './types';
import { ADMINISTRACION_SETUP_SECTION } from './administracionSection';

/**
 * Setup registry — single source of truth for /setup.
 *
 * Lives in core: Configuración is platform chrome. Compose platform
 * Administración with other core Setup sections (e.g. Agentes). Client
 * forks can still extend via their own module if needed later; the
 * default template registry stays here.
 */
export const SETUP_REGISTRY: SetupSection[] = [
  ADMINISTRACION_SETUP_SECTION,
  {
    ID: 'agentes',
    LABEL: 'Agentes',
    items: [
      {
        ID: 'general',
        LABEL: 'Configuración General',
        DESCRIPTION:
          'Prompt del sistema, temperatura y parámetros base de los agentes de IA.',
      },
      {
        ID: 'comparator',
        LABEL: 'A/B Benchmark',
        DESCRIPTION:
          'Compará respuestas de modelos y jueces para evaluar agentes.',
      },
      {
        ID: 'modelos',
        LABEL: 'Modelos de Lenguaje',
        DESCRIPTION:
          'Qué modelo de IA usa cada agente (GPT-4, Claude, etc.) y sus parámetros.',
        BADGE: 'Pronto',
      },
      {
        ID: 'plantillas',
        LABEL: 'Plantillas de Prompt',
        DESCRIPTION:
          'Plantillas pre-armadas que se pueden asignar a un agente como punto de partida.',
        BADGE: 'Pronto',
      },
      {
        ID: 'herramientas',
        LABEL: 'Herramientas (Tools)',
        DESCRIPTION:
          'Tools y funciones que los agentes pueden invocar durante una conversación.',
        BADGE: 'Pronto',
      },
    ],
  },
];
