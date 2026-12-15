import type { SetupSection } from '@/core/setup/types';

/** Module licence key that unlocks the VantiOS entries in Setup → Administración. */
export const VANTIOS_MODULE_KEY = 'vantios';

/**
 * Grant (S26) that shows the Modelos section of Consumo y topes (S7) and lets it change the models. A
 * normal grant: included in the administrator sets and assigned in Permission sets like any other.
 */
export const VANTIOS_MODELS_PERMISSION = 'tool.vantios-models:execute';

/**
 * Grant (S27) that shows Conversaciones: read, open and export other people's VantiOS conversations to
 * diagnose them. A normal grant, included in the administrator sets; every opening is audited.
 */
export const VANTIOS_CONVERSATIONS_PERMISSION = 'tool.vantios-conversations:execute';

type SetupGroup = NonNullable<SetupSection['groups']>[number];

/**
 * Setup → Administración → VantiOS: General, Consumo y topes (with the Modelos section behind the models grant, S26/S7), Instrucciones por cliente (S20) and Conversaciones (only with the conversations grant, S27).
 * The items are views of `/api/v1/admin/vantios/*` (see `core/modules/vantios/setup`). Shown only to tenants that hold the VantiOS licence
 * (see `./sections.ts`); the whole Setup area already requires `setup:manage`.
 */
export const VANTIOS_SETUP_GROUP: SetupGroup = {
  ID: 'vantios',
  LABEL: 'VantiOS',
  items: [
    {
      ID: 'vantios',
      LABEL: 'General',
      DESCRIPTION:
        'Encendé el asistente, elegí cómo se presenta y qué preguntas sugiere, y revisá la privacidad y la retención de las conversaciones.',
    },
    {
      ID: 'vantios-consumo',
      LABEL: 'Consumo y topes',
      DESCRIPTION:
        'Mirá cuánto gasta el equipo con VantiOS, quién lo usa, fijá el presupuesto mensual, el aviso y qué pasa al llegar al tope, y elegí los modelos.',
    },
    {
      ID: 'vantios-instrucciones',
      LABEL: 'Instrucciones por cliente',
      DESCRIPTION:
        'Editá el perfil, el glosario y las reglas que VantiOS usa con tu organización, probalos y publicá una nueva versión.',
    },
    {
      ID: 'vantios-conversaciones',
      LABEL: 'Conversaciones',
      DESCRIPTION:
        'Mirá lo que las personas le preguntaron a VantiOS y cómo respondió, con las herramientas que usó, para encontrar qué falló.',
      REQUIRES_PERMISSION: VANTIOS_CONVERSATIONS_PERMISSION,
    },
  ],
};
