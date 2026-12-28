import type { SetupSection } from '@/core/setup/types';
import { SELLIUM_CHANNELS_GRANT } from './permissions/featureCatalog';
import { VANTIOS_APP_MODELS_ITEM } from './vantiosSection';

/** Licence keys of Sellium: holding either one shows its Setup section. */
export const SELLIUM_MODULE_KEYS = ['sellium-chat', 'sellium-orders'] as const;

/**
 * Setup → Sellium: the entries that are views of Sellium itself. «Modelo de IA» also needs the VantiOS
 * licence and the models grant (S13).
 */
export const SELLIUM_SETUP_SECTION: SetupSection = {
  ID: 'sellium',
  LABEL: 'Sellium',
  items: [
    {
      ID: 'resumen',
      LABEL: 'Resumen',
      DESCRIPTION: 'Cómo viene el chat: cuántos hay abiertos y quién los resuelve.',
      KEYWORDS: 'sellium estadísticas números chat',
    },
    {
      ID: 'canales',
      LABEL: 'Canales',
      DESCRIPTION: 'Por dónde te escriben tus clientes.',
      KEYWORDS: 'sellium canales whatsapp meta número',
      REQUIRES_MODULE: 'sellium-chat',
      REQUIRES_PERMISSION: SELLIUM_CHANNELS_GRANT,
    },
    VANTIOS_APP_MODELS_ITEM,
    {
      ID: 'consumo',
      LABEL: 'Consumo y tope',
      DESCRIPTION: 'Cuánto gasta Sellium en inteligencia artificial, en qué, y su tope del mes.',
      KEYWORDS: 'sellium gasto costo tope presupuesto consumo ia límite',
      REQUIRES_MODULE: 'sellium-chat',
    },
  ],
};
