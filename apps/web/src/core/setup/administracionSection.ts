import type { SetupSection } from '@/core/setup/types';

/**
 * Platform Administración (Conjuntos de permisos / Groups).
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
          ID: 'users',
          LABEL: 'Usuarios',
          DESCRIPTION:
            'Invitá a personas nuevas por correo y enviá enlaces para crear o recuperar la contraseña.',
        },
        {
          ID: 'permission-sets',
          LABEL: 'Conjuntos de permisos',
          DESCRIPTION:
            'Creá conjuntos reutilizables de permisos de objeto y campo, y asignalos a usuarios.',
        },
        {
          ID: 'permission-set-groups',
          LABEL: 'Grupos de conjuntos de permisos',
          DESCRIPTION:
            'Empaquetá varios conjuntos de permisos y asigná el grupo a usuarios de una vez.',
        },
        {
          ID: 'permission-catalog',
          LABEL: 'Catálogo de permisos',
          DESCRIPTION:
            'Todo lo que se puede otorgar, por app y objeto, y qué conjuntos lo dan. Solo lectura.',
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
        {
          ID: 'navegacion',
          LABEL: 'Apps y pestañas',
          DESCRIPTION:
            'Ordená, renombrá, ocultá y creá las apps y pestañas del menú. Nada se elimina: se ocultan.',
        },
      ],
    },
    {
      ID: 'chat-console',
      LABEL: 'Consola',
      items: [
        {
          ID: 'carpetas',
          LABEL: 'Carpetas',
          DESCRIPTION:
            'Definí carpetas org-wide y reglas automáticas para organizar conversaciones de la bandeja de entrada.',
        },
      ],
    },
  ],
};
