import type { SetupGroup, SetupItem, SetupSection } from './types';

/** Ordered leaf hit for Enter → open first match. */
export type SetupQuickFindHit = {
  sectionId: string;
  itemId: string;
  href: string;
  label: string;
  /** Where the menu shows it: «Aplicaciones · Arconte». */
  area: string;
};

export type SetupQuickFindMatch = {
  matchedSectionIds: ReadonlySet<string>;
  /** `${sectionId}:${groupId}` groups that should stay visible / open. */
  matchedGroupKeys: ReadonlySet<string>;
  /** `${sectionId}/${itemId}` leaves that match (or all of a matched folder). */
  matchedItemKeys: ReadonlySet<string>;
  hits: readonly SetupQuickFindHit[];
};

function itemTextMatch(item: SetupItem, query: string): boolean {
  if (item.COMING_SOON) return false;
  return (
    item.LABEL.toLowerCase().includes(query) ||
    item.DESCRIPTION.toLowerCase().includes(query) ||
    (item.KEYWORDS ?? '').toLowerCase().includes(query)
  );
}

function itemHref(sectionId: string, item: SetupItem): string {
  return item.HREF ?? `/setup/${sectionId}/${item.ID}`;
}

/**
 * Salesforce-shaped Quick Find: match leaves (and folders that contain them),
 * keep tree order for Enter-to-open.
 */
export function matchSetupQuickFind(
  sections: readonly SetupSection[],
  rawQuery: string,
): SetupQuickFindMatch {
  const query = rawQuery.trim().toLowerCase();
  if (query === '') {
    const matchedSectionIds = new Set(sections.map((s) => s.ID));
    const matchedGroupKeys = new Set<string>();
    const matchedItemKeys = new Set<string>();
    for (const section of sections) {
      for (const group of section.groups ?? []) {
        matchedGroupKeys.add(`${section.ID}:${group.ID}`);
        for (const item of group.items) {
          matchedItemKeys.add(`${section.ID}/${group.ID}/${item.ID}`);
        }
      }
      for (const item of section.items) {
        matchedItemKeys.add(`${section.ID}/${item.ID}`);
      }
    }
    return {
      matchedSectionIds,
      matchedGroupKeys,
      matchedItemKeys,
      hits: [],
    };
  }

  const matchedSectionIds = new Set<string>();
  const matchedGroupKeys = new Set<string>();
  const matchedItemKeys = new Set<string>();
  const hits: SetupQuickFindHit[] = [];

  const pushHit = (section: SetupSection, item: SetupItem, group?: SetupGroup): void => {
    if (item.COMING_SOON) return;
    const sectionId = section.ID;
    const key = group ? `${sectionId}/${group.ID}/${item.ID}` : `${sectionId}/${item.ID}`;
    if (matchedItemKeys.has(key)) return;
    matchedItemKeys.add(key);
    hits.push({
      sectionId,
      itemId: item.ID,
      href: itemHref(sectionId, item),
      label: item.LABEL,
      area: group ? `${section.LABEL} · ${group.LABEL}` : section.LABEL,
    });
  };

  for (const section of sections) {
    const sectionLabelMatch = section.LABEL.toLowerCase().includes(query);

    if (sectionLabelMatch) {
      matchedSectionIds.add(section.ID);
      for (const group of section.groups ?? []) {
        matchedGroupKeys.add(`${section.ID}:${group.ID}`);
        for (const item of group.items) pushHit(section, item, group);
      }
      for (const item of section.items) pushHit(section, item);
      continue;
    }

    for (const group of section.groups ?? []) {
      const groupKey = `${section.ID}:${group.ID}`;
      const groupLabelMatch = group.LABEL.toLowerCase().includes(query);
      if (groupLabelMatch) {
        matchedSectionIds.add(section.ID);
        matchedGroupKeys.add(groupKey);
        for (const item of group.items) pushHit(section, item, group);
        continue;
      }
      for (const item of group.items) {
        if (!itemTextMatch(item, query)) continue;
        matchedSectionIds.add(section.ID);
        matchedGroupKeys.add(groupKey);
        pushHit(section, item, group);
      }
    }

    for (const item of section.items) {
      if (!itemTextMatch(item, query)) continue;
      matchedSectionIds.add(section.ID);
      pushHit(section, item);
    }
  }

  return { matchedSectionIds, matchedGroupKeys, matchedItemKeys, hits };
}
