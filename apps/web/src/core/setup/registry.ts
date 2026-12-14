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
    ],
  },
];
