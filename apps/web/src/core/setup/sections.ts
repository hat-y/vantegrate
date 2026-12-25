import { sectionLeafItems, type SetupSection } from './types';
import { SETUP_REGISTRY } from './registry';
import { ARCONTE_MODULE_KEY, ARCONTE_SETUP_SECTION } from './arconteSection';
import { LABORATORY_SETUP_SECTION } from './laboratory/section';
import { SELLIUM_MODULE_KEYS, SELLIUM_SETUP_SECTION } from './selliumSection';
import { VANTIOS_MODULE_KEY, VANTIOS_SETUP_GROUP } from './vantiosSection';

/** Any licence that spends in AI: the company total and its general cap. */
const AI_MODULE_KEYS = [VANTIOS_MODULE_KEY, ARCONTE_MODULE_KEY, 'sellium-chat'];

/** The pages of «Aplicaciones» that belong to no app. */
const APPS_SECTION: SetupSection = {
  ID: 'aplicaciones',
  LABEL: 'Aplicaciones',
  items: [
    {
      ID: 'consumo',
      LABEL: 'Consumo y topes',
      DESCRIPTION: 'Cuánto gasta la empresa en inteligencia artificial, el tope general y el de cada app.',
      KEYWORDS: 'gasto costo tope presupuesto consumo ia openrouter límite persona',
    },
  ],
};

/**
 * The Setup sections a tenant sees: the platform registry plus the sections of the modules the
 * tenant is licensed for (`modules` of `GET /api/v1/auth/me`). The Setup area itself is already
 * gated by `setup:manage`, so a section needs no extra permission check here, except the items
 * that name a `REQUIRES_PERMISSION` (grants): they exist only for someone whose
 * `/me` permissions (`permissions`) list it. A caller that does not pass the permissions sees none
 * of them (fail-closed).
 */
export function setupSectionsFor(
  modules: readonly string[],
  permissions: readonly string[] = [],
): SetupSection[] {
  const platform = modules.includes(VANTIOS_MODULE_KEY)
    ? SETUP_REGISTRY.map(withVantiosGroup)
    : SETUP_REGISTRY;
  const all = [
    ...platform,
    ...(modules.some((m) => (SELLIUM_MODULE_KEYS as readonly string[]).includes(m)) ? [SELLIUM_SETUP_SECTION] : []),
    ...(modules.includes(ARCONTE_MODULE_KEY) ? [ARCONTE_SETUP_SECTION] : []),
    ...(modules.some((m) => AI_MODULE_KEYS.includes(m)) ? [APPS_SECTION] : []),
    LABORATORY_SETUP_SECTION,
  ];
  // A section left with nothing to show (Sellium without the models grant, Laboratorio without its
  // own) is not listed.
  return all
    .map((section) => visibleTo(section, modules, permissions))
    .filter(
      (section) =>
        ![SELLIUM_SETUP_SECTION.ID, LABORATORY_SETUP_SECTION.ID].includes(section.ID) ||
        sectionLeafItems(section).length > 0,
    );
}

/** The VantiOS entries live in Administración, after its platform groups. */
function withVantiosGroup(section: SetupSection): SetupSection {
  if (section.ID !== 'administracion') return section;
  return { ...section, groups: [...(section.groups ?? []), VANTIOS_SETUP_GROUP] };
}

/** The section without the items whose required licence or permission the caller does not hold. */
function visibleTo(
  section: SetupSection,
  modules: readonly string[],
  permissions: readonly string[],
): SetupSection {
  const allowed = <T extends { REQUIRES_PERMISSION?: string; REQUIRES_MODULE?: string }>(item: T) =>
    (!item.REQUIRES_PERMISSION || permissions.includes(item.REQUIRES_PERMISSION)) &&
    (!item.REQUIRES_MODULE || modules.includes(item.REQUIRES_MODULE));
  if (
    section.items.every(allowed) &&
    (section.groups ?? []).every((g) => g.items.every(allowed))
  ) {
    return section;
  }
  return {
    ...section,
    items: section.items.filter(allowed),
    groups: section.groups?.map((g) => ({ ...g, items: g.items.filter(allowed) })),
  };
}
