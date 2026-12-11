import type { SetupSection } from '@/core/setup/types';

/** Module licence key that unlocks the Arconte Setup section. */
export const ARCONTE_MODULE_KEY = 'arconte';

/**
 * Setup → Arconte (T10 of arconte-os). Every item is a view of `/api/v1/arconte/settings`
 * (see `core/modules/arconte/components/ArconteSetupPage`). Shown only to tenants that hold the
 * Arconte licence (see `./sections.ts`); the whole Setup area already requires `setup:manage`.
 */
export const ARCONTE_SETUP_SECTION: SetupSection = {
  ID: 'arconte',
  LABEL: 'Arconte',
  items: [],
  groups: [
    {
      ID: 'ingreso',
      LABEL: 'Ingreso',
      items: [
        {
          ID: 'canales',
          LABEL: 'Canales de ingreso',
          DESCRIPTION:
            'Cómo entran los documentos a la Mesa de entrada: subida manual, WhatsApp y correo.',
        },
        {
          ID: 'fiscal',
          LABEL: 'Código fiscal del documento',
          DESCRIPTION:
            'Formatos fiscales que se cruzan con lo que leyó la IA (QR de ARCA en Argentina).',
        },
      ],
    },
    {
      ID: 'lectura',
      LABEL: 'Lectura',
      items: [
        {
          ID: 'lectura',
          LABEL: 'Lectura con IA y aprobación',
          DESCRIPTION:
            'Modelos, umbral de confianza, relectura, aprobación automática y duplicados.',
        },
        {
          ID: 'alertas',
          LABEL: 'Alertas',
          DESCRIPTION:
            'Comparan cada documento con el historial de su proveedor y avisan de vencimientos. Nunca frenan un documento.',
        },
      ],
    },
    {
      ID: 'uso',
      LABEL: 'Uso',
      items: [
        {
          ID: 'preguntas',
          LABEL: 'Preguntas',
          DESCRIPTION:
            'Activa o apaga el cuadro «Preguntale a Arconte» de Estadísticas.',
        },
        {
          ID: 'pantallas',
          LABEL: 'Pantallas y exportación',
          DESCRIPTION:
            'Período al abrir Estadísticas, formato de exportación y minutos de carga manual.',
        },
      ],
    },
  ],
};
