import type { SetupSection } from '@/core/setup/types';

/** Module licence key that unlocks the VantiOS entries in Setup → Administración. */
export const VANTIOS_MODULE_KEY = 'vantios';

type SetupGroup = NonNullable<SetupSection['groups']>[number];

/**
 * Setup → Administración → VantiOS. Both items are views of `/api/v1/admin/vantios/*`
 * (see `core/modules/vantios/setup`). Shown only to tenants that hold the VantiOS licence
 * (see `./sections.ts`); the whole Setup area already requires `setup:manage`.
 */
export const VANTIOS_SETUP_GROUP: SetupGroup = {
  ID: 'vantios',
  LABEL: 'VantiOS',
  items: [
    {
      ID: 'vantios',
      LABEL: 'VantiOS',
      DESCRIPTION:
        'Encendé el asistente, elegí los modelos, fijá el presupuesto mensual y revisá el consumo, los permisos y la privacidad.',
    },
    {
      ID: 'vantios-instrucciones',
      LABEL: 'Instrucciones por cliente',
      DESCRIPTION:
        'Editá el perfil, el glosario y las reglas que VantiOS usa con tu organización, probalos y publicá una nueva versión.',
    },
  ],
};
