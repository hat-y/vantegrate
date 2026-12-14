import type { SetupSection } from '@/core/setup/types';

/** Module licence key that unlocks the VantiOS entries in Setup → Administración. */
export const VANTIOS_MODULE_KEY = 'vantios';

type SetupGroup = NonNullable<SetupSection['groups']>[number];

/**
 * Setup → Administración → VantiOS: General, Modelos, Consumo y topes and Instrucciones por cliente (S20).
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
      ID: 'vantios-modelos',
      LABEL: 'Modelos',
      DESCRIPTION:
        'Elegí qué modelo usa cada nivel de VantiOS, compará precios y mirá cuánto cambiaría el gasto del mes.',
    },
    {
      ID: 'vantios-consumo',
      LABEL: 'Consumo y topes',
      DESCRIPTION:
        'Mirá cuánto gasta el equipo con VantiOS, quién lo usa y fijá el presupuesto mensual, el aviso y qué pasa al llegar al tope.',
    },
    {
      ID: 'vantios-instrucciones',
      LABEL: 'Instrucciones por cliente',
      DESCRIPTION:
        'Editá el perfil, el glosario y las reglas que VantiOS usa con tu organización, probalos y publicá una nueva versión.',
    },
  ],
};
