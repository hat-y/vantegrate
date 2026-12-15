import type { SetupSection } from './types';

/** Group label for crumbs when the item lives under a named group. */
export function breadcrumbGroupLabel(
  section: SetupSection,
  itemId: string,
): string | null {
  const group = section.groups?.find((g) =>
    g.items.some((item) => item.ID === itemId),
  );
  return group?.LABEL ?? null;
}
