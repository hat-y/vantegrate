'use client';

import React, { useCallback, useEffect, useMemo, useReducer, useRef } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import type { SetupItem, SetupSection } from '../types';
import { shouldFlattenGroups } from '../hierarchy';

const TREE_FOCUS =
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 focus-visible:ring-offset-1 focus-visible:ring-offset-surface';

function Chevron({ open }: { open: boolean }) {
  return (
    <svg
      className={[
        'h-3.5 w-3.5 flex-shrink-0 text-text-muted transition-transform duration-150',
        open ? 'rotate-90' : '',
      ].join(' ')}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      aria-hidden="true"
    >
      <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
    </svg>
  );
}

function LeafLink({
  href,
  label,
  active,
  emphasize,
  pending,
}: {
  href: string;
  label: string;
  active: boolean;
  emphasize?: boolean;
  pending?: boolean;
}) {
  return (
    <Link
      href={href}
      aria-current={active ? 'page' : undefined}
      className={[
        'relative block rounded-sm py-1.5 pl-7 pr-2 text-[13px] leading-snug transition-colors',
        TREE_FOCUS,
        active
          ? 'bg-primary/[0.08] font-semibold text-primary before:absolute before:inset-y-0 before:left-0 before:w-px before:bg-primary'
          : pending
            ? 'text-text-muted hover:bg-black/[0.03]'
            : emphasize
              ? 'font-medium text-text-main hover:bg-black/[0.04]'
              : 'text-text-main hover:bg-black/[0.04]',
      ].join(' ')}
    >
      <span className="flex items-center gap-1.5">
        <span className="min-w-0 truncate">{label}</span>
        {pending ? (
          <span className="flex-shrink-0 text-[10px] font-semibold uppercase tracking-wide text-text-muted">
            Pronto
          </span>
        ) : null}
      </span>
    </Link>
  );
}

export interface SetupSidebarProps {
  sections: SetupSection[];
  matchedSectionIds: ReadonlySet<string>;
  matchedGroupKeys: ReadonlySet<string>;
  matchedItemKeys: ReadonlySet<string>;
  searchActive?: boolean;
}

type ExpandState = {
  sections: ReadonlySet<string>;
  groups: ReadonlySet<string>;
};

type ExpandAction =
  | { type: 'toggle-section'; id: string }
  | { type: 'toggle-group'; id: string }
  | {
      type: 'sync-route';
      sectionId: string | null;
      groupKey: string | null;
    };

/**
 * When a section has groups, prefer those over flat items for the leaf list
 * used by flatten helpers. Flattening is currently off (see hierarchy.ts).
 */

function sectionDirectLeaves(section: SetupSection): SetupItem[] {
  if (shouldFlattenGroups(section) && section.groups) {
    return section.groups[0].items;
  }
  return section.items;
}

/**
 * Sidebar tree for /setup.
 * Section → group folders (e.g. Usuario) → leaves.
 * Only the leaf (or section landing) owns the active wash.
 */
export function SetupSidebar({
  sections,
  matchedSectionIds,
  matchedGroupKeys,
  matchedItemKeys,
  searchActive = false,
}: SetupSidebarProps) {
  const pathname = usePathname() ?? '';
  const router = useRouter();

  const match = pathname.match(/^\/setup\/([^/]+)(?:\/([^/]+))?/);
  const activeSectionId = match?.[1] ?? null;
  const activeItemId = match?.[2] ?? null;

  const activeGroupId = useMemo(() => {
    if (!activeSectionId || !activeItemId) return null;
    const section = sections.find((s) => s.ID === activeSectionId);
    if (!section?.groups) return null;
    const group = section.groups.find((g) =>
      g.items.some((i) => i.ID === activeItemId),
    );
    return group?.ID ?? null;
  }, [sections, activeSectionId, activeItemId]);

  const activeGroupKey =
    activeSectionId && activeGroupId
      ? `${activeSectionId}:${activeGroupId}`
      : null;

  const [expanded, dispatch] = useReducer(
    (current: ExpandState, action: ExpandAction): ExpandState => {
      if (action.type === 'toggle-section') {
        const next = new Set(current.sections);
        if (next.has(action.id)) next.delete(action.id);
        else next.add(action.id);
        return { ...current, sections: next };
      }
      if (action.type === 'toggle-group') {
        const next = new Set(current.groups);
        if (next.has(action.id)) next.delete(action.id);
        else next.add(action.id);
        return { ...current, groups: next };
      }
      const sectionsNext = new Set(current.sections);
      const groupsNext = new Set(current.groups);
      if (action.sectionId) sectionsNext.add(action.sectionId);
      if (action.groupKey) groupsNext.add(action.groupKey);
      return { sections: sectionsNext, groups: groupsNext };
    },
    undefined,
    (): ExpandState => {
      const sectionIds = new Set<string>();
      const groupIds = new Set<string>();
      const seedSectionId = activeSectionId ?? sections[0]?.ID ?? null;
      if (seedSectionId) {
        sectionIds.add(seedSectionId);
        if (activeGroupKey) {
          groupIds.add(activeGroupKey);
        } else {
          const section = sections.find((s) => s.ID === seedSectionId);
          const firstGroup = section?.groups?.[0];
          if (firstGroup) {
            groupIds.add(`${seedSectionId}:${firstGroup.ID}`);
          }
        }
      }
      return { sections: sectionIds, groups: groupIds };
    },
  );

  const routeKey = `${activeSectionId ?? ''}/${activeGroupKey ?? ''}`;
  const lastSyncedRoute = useRef<string | null>(null);
  useEffect(() => {
    if (lastSyncedRoute.current === routeKey) return;
    lastSyncedRoute.current = routeKey;
    dispatch({
      type: 'sync-route',
      sectionId: activeSectionId,
      groupKey: activeGroupKey,
    });
  }, [routeKey, activeSectionId, activeGroupKey]);

  const expandedSections = useMemo<ReadonlySet<string>>(() => {
    const result = new Set<string>(expanded.sections);
    if (searchActive) {
      for (const id of matchedSectionIds) result.add(id);
    }
    return result;
  }, [expanded.sections, matchedSectionIds, searchActive]);

  const expandedGroups = useMemo<ReadonlySet<string>>(() => {
    const result = new Set<string>(expanded.groups);
    if (searchActive) {
      for (const key of matchedGroupKeys) result.add(key);
    }
    return result;
  }, [expanded.groups, matchedGroupKeys, searchActive]);

  const toggleSection = useCallback((sectionId: string): void => {
    dispatch({ type: 'toggle-section', id: sectionId });
  }, []);

  const onSectionRowClick = useCallback(
    (sectionId: string, isExpanded: boolean): void => {
      toggleSection(sectionId);
      if (!isExpanded) {
        router.push(`/setup/${sectionId}`);
      }
    },
    [router, toggleSection],
  );

  const toggleGroup = useCallback((sectionId: string, groupId: string): void => {
    dispatch({ type: 'toggle-group', id: `${sectionId}:${groupId}` });
  }, []);

  const visibleSections = searchActive
    ? sections.filter((s) => matchedSectionIds.has(s.ID))
    : sections;

  return (
    <nav aria-label="Secciones de Configuración" className="w-full">
      <ul className="flex flex-col gap-1">
        {visibleSections.map((section) => {
          const isSectionRoute = section.ID === activeSectionId;
          const isSectionLanding = isSectionRoute && !activeItemId;
          const isExpanded = expandedSections.has(section.ID);
          const flatten = shouldFlattenGroups(section);

          const directLeaves = sectionDirectLeaves(section).filter((item) =>
            searchActive
              ? matchedItemKeys.has(`${section.ID}/${item.ID}`)
              : true,
          );

          const multiGroups = flatten
            ? []
            : (section.groups ?? []).filter((group) => {
                if (!searchActive) return true;
                return matchedGroupKeys.has(`${section.ID}:${group.ID}`);
              });

          return (
            <li key={section.ID}>
              <button
                type="button"
                onClick={() => onSectionRowClick(section.ID, isExpanded)}
                aria-expanded={isExpanded}
                aria-controls={`setup-section-items-${section.ID}`}
                className={[
                  'flex w-full items-center gap-1.5 rounded-sm px-1.5 py-1.5 text-left text-[13px] font-semibold transition-colors',
                  TREE_FOCUS,
                  isSectionLanding
                    ? 'bg-primary/[0.08] text-primary'
                    : 'text-text-main hover:bg-black/[0.04]',
                ].join(' ')}
              >
                <Chevron open={isExpanded} />
                <span className="min-w-0 flex-1 truncate">{section.LABEL}</span>
              </button>

              {isExpanded ? (
                <ul
                  id={`setup-section-items-${section.ID}`}
                  className="mt-0.5 flex flex-col gap-px border-l border-border-subtle ml-2.5 pl-1"
                >
                  {multiGroups.map((group) => {
                    const groupKey = `${section.ID}:${group.ID}`;
                    const groupOpen = expandedGroups.has(groupKey);
                    const groupItems = group.items.filter((item) =>
                      searchActive
                        ? matchedItemKeys.has(`${section.ID}/${item.ID}`)
                        : true,
                    );
                    if (searchActive && groupItems.length === 0) return null;

                    return (
                      <li key={group.ID}>
                        <button
                          type="button"
                          onClick={() => toggleGroup(section.ID, group.ID)}
                          aria-expanded={groupOpen}
                          aria-controls={`setup-group-${groupKey}`}
                          className={[
                            'flex w-full items-center gap-1.5 rounded-sm px-1.5 py-1 text-left text-[12px] font-medium text-text-muted transition-colors hover:bg-black/[0.04] hover:text-text-main',
                            TREE_FOCUS,
                          ].join(' ')}
                        >
                          <Chevron open={groupOpen} />
                          <span className="truncate">{group.LABEL}</span>
                        </button>
                        {groupOpen ? (
                          <ul
                            id={`setup-group-${groupKey}`}
                            className="flex flex-col gap-px"
                          >
                            {groupItems.map((item) => (
                              <li key={item.ID}>
                                <LeafLink
                                  href={`/setup/${section.ID}/${item.ID}`}
                                  label={item.LABEL}
                                  active={
                                    isSectionRoute && item.ID === activeItemId
                                  }
                                  emphasize={
                                    searchActive &&
                                    matchedItemKeys.has(
                                      `${section.ID}/${item.ID}`,
                                    )
                                  }
                                  pending={Boolean(item.BADGE)}
                                />
                              </li>
                            ))}
                          </ul>
                        ) : null}
                      </li>
                    );
                  })}

                  {directLeaves.map((item) => (
                    <li key={item.ID}>
                      <LeafLink
                        href={`/setup/${section.ID}/${item.ID}`}
                        label={item.LABEL}
                        active={isSectionRoute && item.ID === activeItemId}
                        emphasize={
                          searchActive &&
                          matchedItemKeys.has(`${section.ID}/${item.ID}`)
                        }
                        pending={Boolean(item.BADGE)}
                      />
                    </li>
                  ))}
                </ul>
              ) : null}
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
