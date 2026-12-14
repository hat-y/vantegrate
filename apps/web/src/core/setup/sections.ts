import type { SetupSection } from './types';
import { SETUP_REGISTRY } from './registry';
import { ARCONTE_MODULE_KEY, ARCONTE_SETUP_SECTION } from './arconteSection';
import { VANTIOS_MODULE_KEY, VANTIOS_SETUP_GROUP } from './vantiosSection';

/**
 * The Setup sections a tenant sees: the platform registry plus the sections of the modules the
 * tenant is licensed for (`modules` of `GET /api/v1/auth/me`). The Setup area itself is already
 * gated by `setup:manage`, so a section needs no extra permission check here, except the items
 * that name a `REQUIRES_PERMISSION` (platform-only grants): they exist only for someone whose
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
  const all = modules.includes(ARCONTE_MODULE_KEY) ? [...platform, ARCONTE_SETUP_SECTION] : platform;
  return all.map((section) => visibleTo(section, permissions));
}

/** The VantiOS entries live in Administración, after its platform groups. */
function withVantiosGroup(section: SetupSection): SetupSection {
  if (section.ID !== 'administracion') return section;
  return { ...section, groups: [...(section.groups ?? []), VANTIOS_SETUP_GROUP] };
}

/** The section without the items whose required permission the caller does not hold. */
function visibleTo(section: SetupSection, permissions: readonly string[]): SetupSection {
  const allowed = <T extends { REQUIRES_PERMISSION?: string }>(item: T) =>
    !item.REQUIRES_PERMISSION || permissions.includes(item.REQUIRES_PERMISSION);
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
