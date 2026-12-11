import { createNavApp } from '@/core/navigation/createNavApp';

/**
 * Arconte app tile and its tabs: Estadísticas, Mesa de entrada, Consola (same order and slugs as
 * the backend seed, `backend/crates/vantegrate-core-store/src/navigation.rs`).
 *
 * Tabs stay ungated here: the launcher gates the app by its grant and the backend navigation
 * (default-deny) decides which tabs a person gets.
 */
export const ARCONTE_NAV = createNavApp({
  id: 'arconte',
  label: 'Arconte',
  icon: 'arconte',
  tabs: [
    {
      id: 'estadisticas',
      label: 'Estadísticas',
      slug: 'estadisticas',
      componentKey: 'ArconteStatsPage',
    },
    {
      id: 'mesa-de-entrada',
      label: 'Mesa de entrada',
      slug: 'mesa-de-entrada',
      componentKey: 'ArconteInboxPage',
    },
    {
      id: 'consola',
      label: 'Consola',
      slug: 'consola',
      componentKey: 'ArconteConsolePage',
    },
  ],
});
