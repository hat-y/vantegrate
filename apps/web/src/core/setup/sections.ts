import type { SetupSection } from './types';
import { SETUP_REGISTRY } from './registry';
import { ARCONTE_MODULE_KEY, ARCONTE_SETUP_SECTION } from './arconteSection';

/**
 * The Setup sections a tenant sees: the platform registry plus the sections of the modules the
 * tenant is licensed for (`modules` of `GET /api/v1/auth/me`). The Setup area itself is already
 * gated by `setup:manage`, so a section needs no extra permission check here.
 */
export function setupSectionsFor(modules: readonly string[]): SetupSection[] {
  return modules.includes(ARCONTE_MODULE_KEY)
    ? [...SETUP_REGISTRY, ARCONTE_SETUP_SECTION]
    : SETUP_REGISTRY;
}
