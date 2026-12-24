import type { SetupSection } from '@/core/setup/types';
import { VANTIOS_APP_MODELS_ITEM } from './vantiosSection';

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
  items: [
    {
      ID: 'resumen',
      LABEL: 'Resumen',
      DESCRIPTION: 'Cuántos documentos entraron, en qué están y cuántos se leyeron sin tocar.',
      KEYWORDS: 'arconte estadísticas números documentos',
    },
    {
      ID: 'canales',
      LABEL: 'Canales y exportación',
      DESCRIPTION: 'Por dónde entran los documentos y en qué formato se exportan.',
      KEYWORDS: 'canales de ingreso whatsapp correo subida manual pantallas exportación excel csv minutos',
    },
    {
      ID: 'lectura',
      LABEL: 'Lectura y aprobación',
      DESCRIPTION: 'Cuándo se aprueba solo, cuándo lo mira una persona y qué código fiscal se comprueba.',
      KEYWORDS: 'umbral confianza duplicados código fiscal del documento qr arca',
    },
    {
      ID: 'alertas',
      LABEL: 'Alertas',
      DESCRIPTION:
        'Comparan cada documento con el historial de su proveedor y avisan de vencimientos. Nunca frenan un documento.',
    },
    VANTIOS_APP_MODELS_ITEM,
    {
      ID: 'consumo',
      LABEL: 'Consumo y tope',
      DESCRIPTION: 'Cuánto gasta Arconte en inteligencia artificial, en qué, y su tope del mes.',
      KEYWORDS: 'arconte gasto costo tope presupuesto consumo ia límite',
    },
  ],
};
