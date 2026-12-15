import type { SetupSection } from '@/core/setup/types';
import { VANTIOS_APP_MODELS_ITEM } from './vantiosSection';

/** Licence keys of Sellium: holding either one shows its Setup section. */
export const SELLIUM_MODULE_KEYS = ['sellium-chat', 'sellium-orders'] as const;

/**
 * Setup → Sellium: the entries that are views of Sellium itself. Today only «Modelo de IA» (S13), which
 * needs the VantiOS licence and the models grant; the section is empty, so hidden, without them.
 */
export const SELLIUM_SETUP_SECTION: SetupSection = {
  ID: 'sellium',
  LABEL: 'Sellium',
  items: [VANTIOS_APP_MODELS_ITEM],
};
