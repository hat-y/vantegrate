'use client';

import React, { useMemo, useState, useSyncExternalStore } from 'react';
import { ChevronDown } from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type { SetupItem, SetupSection } from '../types';

const LINK_FOCUS =
  'focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary';

function isActive(pathname: string, href: string): boolean {
  return pathname === href || pathname.startsWith(`${href}/`);
}

function SidebarItem({
  item,
  pathname,
  onNavigate,
}: {
  item: SetupItem;
  pathname: string;
  onNavigate?: () => void;
}) {
  if (item.COMING_SOON || !item.HREF) {
    return (
      <li>
        <span
          aria-disabled="true"
          className="flex items-center justify-between gap-2 rounded-lg px-3 py-2 text-sm text-text-muted"
        >
          <span className="min-w-0">{item.LABEL}</span>
          <span className="flex-shrink-0 rounded-full border border-border-subtle bg-surface-alt px-2 py-0.5 text-xs font-semibold">
            Próximamente
          </span>
        </span>
      </li>
    );
  }
  const active = isActive(pathname, item.HREF);
  return (
    <li>
      <Link
        href={item.HREF}
        onClick={onNavigate}
        aria-current={active ? 'page' : undefined}
        className={[
          'block rounded-lg px-3 py-2 text-sm transition-colors',
          LINK_FOCUS,
          active
            ? 'border-l-2 border-vantios-arc bg-surface-workspace pl-2.5 font-semibold text-text-main'
            : 'text-text-main hover:bg-surface-alt',
        ].join(' ')}
      >
        {item.LABEL}
      </Link>
      {item.HINT ? <p className="px-3 pb-1 text-xs text-text-muted">{item.HINT}</p> : null}
    </li>
  );
}

export interface SetupSidebarProps {
  /** The regrouped navigation (`setupNavFor`). */
  sections: SetupSection[];
  matchedItemKeys: ReadonlySet<string>;
  searchActive?: boolean;
  /** Optional callback fired when a navigation link is clicked (used to close the mobile drawer). */
  onNavigate?: () => void;
}

const STORAGE_KEY = 'setup-sidebar-groups';

const listeners = new Set<() => void>();
function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  window.addEventListener('storage', listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', listener);
  };
}
function snapshot(): string | null {
  try {
    return window.localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}
function parseStored(raw: string | null): Record<string, boolean> {
  try {
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    if (!parsed || typeof parsed !== 'object') return {};
    return Object.fromEntries(
      Object.entries(parsed).filter(([, v]) => typeof v === 'boolean'),
    ) as Record<string, boolean>;
  } catch {
    return {};
  }
}
function writeStored(state: Record<string, boolean>): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    /* private mode or full storage: the state just is not remembered */
  }
  listeners.forEach((l) => l());
}

/**
 * Sidebar of /setup: collapsible task areas plus an `Aplicaciones` parent block nesting product
 * groups (Sellium, Arconte, VantiOS). Active parents and sub-groups start open on arrival; other
 * open states persist in localStorage. During Quick Find only matching items stay visible.
 */
function findActivePath(
  sections: readonly SetupSection[],
  pathname: string,
): { currentSection: string | undefined; currentSubGroup: string | undefined } {
  for (const s of sections) {
    if (s.items.some((i) => i.HREF && isActive(pathname, i.HREF))) {
      return { currentSection: s.ID, currentSubGroup: undefined };
    }
    for (const g of s.groups ?? []) {
      if (g.items.some((i) => i.HREF && isActive(pathname, i.HREF))) {
        return { currentSection: s.ID, currentSubGroup: g.ID };
      }
    }
  }
  return { currentSection: sections[0]?.ID, currentSubGroup: undefined };
}

export function SetupSidebar({
  sections,
  matchedItemKeys,
  searchActive = false,
  onNavigate,
}: SetupSidebarProps) {
  const pathname = usePathname() ?? '';
  const { currentSection, currentSubGroup } = findActivePath(sections, pathname);

  const routeKey = `${currentSection ?? ''}:${currentSubGroup ?? ''}`;
  // Server render and hydration see `null` (nothing stored); the stored state comes right after.
  const raw = useSyncExternalStore(subscribe, snapshot, () => null);
  const stored = useMemo(() => parseStored(raw), [raw]);
  // Closing the active group/parent lasts only during this visit and re-opens on arrival.
  const [closedVisit, setClosedVisit] = useState<{
    routeKey: string;
    closed: Record<string, boolean>;
  }>({
    routeKey,
    closed: {},
  });
  if (closedVisit.routeKey !== routeKey) {
    setClosedVisit({ routeKey, closed: {} });
  }

  const isActiveId = (id: string): boolean => id === currentSection || id === currentSubGroup;
  const isOpen = (id: string): boolean => {
    if (isActiveId(id)) {
      return !(closedVisit.routeKey === routeKey && closedVisit.closed[id]);
    }
    return stored[id] ?? false;
  };
  const toggle = (id: string): void => {
    if (isActiveId(id)) {
      setClosedVisit((prev) => ({
        routeKey,
        closed: {
          ...(prev.routeKey === routeKey ? prev.closed : {}),
          [id]: !isOpen(id) ? false : true,
        },
      }));
      return;
    }
    writeStored({ ...stored, [id]: !isOpen(id) });
  };

  return (
    <div className="flex flex-col gap-1">
      {sections.map((section) => {
        if (section.groups && section.groups.length > 0) {
          const visibleSubGroups = section.groups
            .map((g) => ({
              group: g,
              items: g.items.filter((item) =>
                searchActive ? matchedItemKeys.has(`${section.ID}/${g.ID}/${item.ID}`) : true,
              ),
            }))
            .filter(({ items }) => items.length > 0);
          if (visibleSubGroups.length === 0) return null;
          const parentOpen = searchActive || isOpen(section.ID);
          const parentPanelId = `setup-nav-${section.ID}`;

          return (
            <div
              key={section.ID}
              className="mt-2 border-t border-border-subtle pt-2"
            >
              <button
                type="button"
                aria-expanded={parentOpen}
                aria-controls={parentPanelId}
                onClick={() => toggle(section.ID)}
                className={[
                  'flex min-h-10 w-full items-center justify-between gap-2 rounded-lg px-3 py-2 text-left text-xs font-semibold uppercase tracking-wide text-text-muted transition-colors hover:bg-surface-alt hover:text-text-main',
                  LINK_FOCUS,
                ].join(' ')}
              >
                <span className="min-w-0">{section.LABEL}</span>
                <ChevronDown
                  className={`size-4 shrink-0 text-text-muted transition-transform ${parentOpen ? 'rotate-180' : ''}`}
                  aria-hidden="true"
                />
              </button>
              <div
                id={parentPanelId}
                hidden={!parentOpen}
                className="ml-2 mt-1 flex flex-col gap-1 border-l border-border-subtle pl-2 pb-1"
              >
                {visibleSubGroups.map(({ group, items }) => {
                  const subOpen = searchActive || isOpen(group.ID);
                  const subListId = `setup-nav-${section.ID}-${group.ID}`;
                  return (
                    <nav key={group.ID} aria-label={group.LABEL}>
                      <button
                        type="button"
                        aria-expanded={subOpen}
                        aria-controls={subListId}
                        onClick={() => toggle(group.ID)}
                        className={[
                          'flex min-h-10 w-full items-center justify-between gap-2 rounded-lg px-3 py-2 text-left text-sm font-semibold text-text-main transition-colors hover:bg-surface-alt',
                          LINK_FOCUS,
                        ].join(' ')}
                      >
                        <span className="min-w-0">{group.LABEL}</span>
                        <ChevronDown
                          className={`size-4 shrink-0 text-text-muted transition-transform ${subOpen ? 'rotate-180' : ''}`}
                          aria-hidden="true"
                        />
                      </button>
                      <ul id={subListId} hidden={!subOpen} className="flex flex-col gap-px pb-1.5 pt-0.5">
                        {items.map((item) => (
                          <SidebarItem
                            key={item.ID}
                            item={item}
                            pathname={pathname}
                            onNavigate={onNavigate}
                          />
                        ))}
                      </ul>
                    </nav>
                  );
                })}
              </div>
            </div>
          );
        }

        const items = section.items.filter((item) =>
          searchActive ? matchedItemKeys.has(`${section.ID}/${item.ID}`) : true,
        );
        if (items.length === 0) return null;
        const open = searchActive || isOpen(section.ID);
        const listId = `setup-nav-${section.ID}`;
        return (
          <nav key={section.ID} aria-label={section.LABEL}>
            <button
              type="button"
              aria-expanded={open}
              aria-controls={listId}
              onClick={() => toggle(section.ID)}
              className={[
                'flex min-h-10 w-full items-center justify-between gap-2 rounded-lg px-3 py-2 text-left text-[15px] font-semibold text-text-main transition-colors hover:bg-surface-alt',
                LINK_FOCUS,
              ].join(' ')}
            >
              <span className="min-w-0">{section.LABEL}</span>
              <ChevronDown
                className={`size-4 shrink-0 text-text-muted transition-transform ${open ? 'rotate-180' : ''}`}
                aria-hidden="true"
              />
            </button>
            <ul id={listId} hidden={!open} className="flex flex-col gap-px pb-2 pt-1">
              {items.map((item) => (
                <SidebarItem
                  key={item.ID}
                  item={item}
                  pathname={pathname}
                  onNavigate={onNavigate}
                />
              ))}
            </ul>
          </nav>
        );
      })}
    </div>
  );
}
