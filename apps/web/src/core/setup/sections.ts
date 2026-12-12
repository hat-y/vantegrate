import type { SetupSection } from './types';
import { SETUP_REGISTRY } from './registry';
import { ARCONTE_MODULE_KEY, ARCONTE_SETUP_SECTION } from './arconteSection';
import { VANTIOS_MODULE_KEY, VANTIOS_SETUP_GROUP } from './vantiosSection';

/**
 * The Setup sections a tenant sees: the platform registry plus the sections of the modules the
 * tenant is licensed for (`modules` of `GET /api/v1/auth/me`). The Setup area itself is already
 * gated by `setup:manage`, so a section needs no extra permission check here.
 */
export function setupSectionsFor(modules: readonly string[]): SetupSection[] {
  const platform = modules.includes(VANTIOS_MODULE_KEY)
    ? SETUP_REGISTRY.map(withVantiosGroup)
    : SETUP_REGISTRY;
  return modules.includes(ARCONTE_MODULE_KEY) ? [...platform, ARCONTE_SETUP_SECTION] : platform;
}

/** The VantiOS entries live in Administración, after its platform groups. */
function withVantiosGroup(section: SetupSection): SetupSection {
  if (section.ID !== 'administracion') return section;
  return { ...section, groups: [...(section.groups ?? []), VANTIOS_SETUP_GROUP] };
}
