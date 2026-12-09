import type { SetupSection } from '@/core/setup/types';

/**
 * Platform Administración (Permission Sets / Groups / Profiles).
 * Composed into SETUP_REGISTRY in `./registry.ts`.
 */
export const ADMINISTRACION_SETUP_SECTION: SetupSection = {
  ID: 'administracion',
  LABEL: 'Administración',
  items: [],
  groups: [
    {
      ID: 'user',
      LABEL: 'Usuario',
      items: [
        {
          ID: 'permission-sets',
          LABEL: 'Permission Sets',
          DESCRIPTION:
            'Creá conjuntos reutilizables de permisos de objeto y campo, y asignalos a usuarios.',
        },
        {
          ID: 'permission-set-groups',
          LABEL: 'Permission Set Groups',
          DESCRIPTION:
            'Empaquetá varios Permission Sets y asigná el grupo a usuarios de una vez.',
        },
        {
          ID: 'profiles',
          LABEL: 'Profiles',
          DESCRIPTION:
            'Definí qué Apps de Vantegrate puede abrir cada perfil. Los objetos se gestionan con Permission Sets.',
        },
      ],
    },
    {
      ID: 'general',
      LABEL: 'General',
      items: [
        {
          ID: 'moneda',
          LABEL: 'Moneda',
          DESCRIPTION:
            'Elegí la moneda por defecto de la organización (ARS o USD) para los productos nuevos.',
        },
      ],
    },
    {
      ID: 'chat-console',
      LABEL: 'Chat Console',
      items: [
        {
          ID: 'carpetas',
          LABEL: 'Carpetas',
          DESCRIPTION:
            'Definí carpetas org-wide y reglas automáticas para organizar conversaciones del inbox.',
        },
      ],
    },
  ],
};
