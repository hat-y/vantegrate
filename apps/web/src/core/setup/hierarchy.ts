import type { SetupSection } from './types';

/**
 * Whether to collapse a lone group into the section (no group header).
 *
 * Keep groups visible even when there is only one (e.g. Administración →
 * Usuario) so admins can see the IA separation. Flatten only when there
 * are zero groups — i.e. never for Administración today.
 */
export function shouldFlattenGroups(_section: SetupSection): boolean {
  return false;
}

/**
 * Group label for crumbs when the item lives under a named group.
 */
export function breadcrumbGroupLabel(
  section: SetupSection,
  itemId: string,
): string | null {
  if (shouldFlattenGroups(section)) return null;
  const group = section.groups?.find((g) =>
    g.items.some((item) => item.ID === itemId),
  );
  return group?.LABEL ?? null;
}
