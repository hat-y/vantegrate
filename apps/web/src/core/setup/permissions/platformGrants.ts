/**
 * Platform-only grants (S26): capabilities that a tenant administrator can neither add to a set,
 * remove from it, nor hand out by assigning the set that holds one. Vantegrate's `provision` writes
 * them (the API answers 403 `PLATFORM_GRANT` and the database refuses the app role). The editor
 * never offers them: no checkbox, not in a clone, and a set that holds one is marked as managed.
 */
export const PLATFORM_ONLY_GRANTS: ReadonlyArray<string> = ['tool.vantios-models:execute'];

export const isPlatformGrant = (grant: string): boolean => PLATFORM_ONLY_GRANTS.includes(grant);

export const holdsPlatformGrant = (grants: ReadonlyArray<string>): boolean => grants.some(isPlatformGrant);

/** The grants without the platform-only ones (a copy of a set must not try to carry them). */
export const withoutPlatformGrants = (grants: ReadonlyArray<string>): string[] =>
  grants.filter((g) => !isPlatformGrant(g));
