import type { SetupSection } from '@/core/setup/types';

/** Grant (S12) that shows Setup › Credenciales externas. A normal grant, assigned in Conjuntos de permisos. */
export const EXTERNAL_CREDENTIALS_PERMISSION = 'tool.external-credentials:execute';

/** Grant that shows Setup › Correo. A normal grant, assigned in Conjuntos de permisos. */
export const EMAIL_MAILBOX_PERMISSION = 'tool.email-mailbox:execute';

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
      ],
    },
    {
      ID: 'general',
      LABEL: 'General',
      items: [
        {
          ID: 'empresa',
          LABEL: 'Datos de la empresa',
          DESCRIPTION:
            'Configurá el nombre visible, el logo del inicio de sesión y los datos generales de tu organización.',
        },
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
        {
          ID: 'credenciales-externas',
          LABEL: 'Credenciales externas',
          DESCRIPTION:
            'Cargá las claves propias de tu organización para servicios externos, como OpenRouter. Se guardan cifradas y nunca se vuelven a mostrar.',
          REQUIRES_PERMISSION: EXTERNAL_CREDENTIALS_PERMISSION,
        },
        {
          ID: 'correo',
          LABEL: 'Correo',
          DESCRIPTION:
            'Casillas de correo de tu organización: el reenvío que lleva los adjuntos a Arconte, los últimos correos recibidos y los límites de cada casilla.',
          REQUIRES_PERMISSION: EMAIL_MAILBOX_PERMISSION,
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
