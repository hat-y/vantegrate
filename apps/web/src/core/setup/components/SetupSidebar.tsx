'use client';

import React, { useMemo, useState, useSyncExternalStore } from 'react';
import { ChevronRight, Gauge, LoaderCircle } from 'lucide-react';
import Link, { useLinkStatus } from 'next/link';
import { usePathname } from 'next/navigation';
import type { SetupItem, SetupSection } from '../types';
import { AppMark, AreaIcon, ClientMark, type SetupAppId } from './home/icons';

const LINK_FOCUS =
  'focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary';

/** Hover and press share the warm tone of the current page, one step lighter each. */
const ROW_STATES = 'hover:bg-surface-workspace/60 active:bg-surface-workspace';

function isActive(pathname: string, href: string): boolean {
  return pathname === href || pathname.startsWith(`${href}/`);
}

const APPS_SUMMARY = '/setup/aplicaciones';
const COMPANY_SUMMARY = ['/setup', '/setup/resumen'];

/**
 * Shown inside the entry that was clicked while its page is on the way (Setup has no page
 * fallback: React would keep it at least 300 ms). `idle` takes its place otherwise.
 */
function LinkPending({ idle = null }: { idle?: React.ReactNode }) {
  const { pending } = useLinkStatus();
  if (!pending) return idle;
  return (
    <span role="status" aria-label="Cargando" className="ml-auto flex shrink-0 pl-2 text-primary">
      <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
    </span>
  );
}

function SidebarItem({ item, pathname }: { item: SetupItem; pathname: string }) {
  if (!item.HREF) return null;
  const active = isActive(pathname, item.HREF);
  return (
    <li>
      <Link
        href={item.HREF}
        aria-current={active ? 'page' : undefined}
        className={[
          'flex min-h-11 items-center rounded-lg px-3 py-2 text-sm font-normal transition-colors @[920px]/workspace:min-h-9',
          LINK_FOCUS,
          active ? 'bg-surface-workspace text-primary' : `text-text-muted hover:text-text-main ${ROW_STATES}`,
        ].join(' ')}
      >
        <span className="min-w-0">{item.LABEL}</span>
        <LinkPending />
      </Link>
      {item.HINT ? <p className="px-3 pb-1 text-xs text-text-muted">{item.HINT}</p> : null}
    </li>
  );
}

/** A summary page shown as a row of the menu, with its mark; in the list it points on, like an area. */
function SummaryLink({
  href,
  active,
  icon,
  label = 'Resumen',
  chevron = false,
}: {
  href: string;
  label?: string;
  active: boolean;
  icon: React.ReactNode;
  chevron?: boolean;
}) {
  return (
    <Link
      href={href}
      aria-current={active ? 'page' : undefined}
      className={[
        'flex min-h-11 items-center gap-3 rounded-lg px-3 py-2 text-sm transition-colors',
        LINK_FOCUS,
        active ? 'bg-surface-workspace font-semibold text-primary' : `font-normal text-text-main ${ROW_STATES}`,
      ].join(' ')}
    >
      {icon}
      <span>{label}</span>
      <LinkPending
        idle={chevron ? <ChevronRight className="ml-auto size-4 shrink-0 text-text-muted" aria-hidden="true" /> : null}
      />
    </Link>
  );
}

function GroupButton({
  label,
  icon,
  open,
  panelId,
  onClick,
}: {
  label: string;
  icon: React.ReactNode;
  open: boolean;
  panelId: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-expanded={open}
      aria-controls={panelId}
      onClick={onClick}
      className={[
        'flex min-h-11 w-full items-center justify-between gap-3 rounded-lg px-3 py-2 text-left text-sm text-text-main transition-colors',
        open ? 'font-semibold' : 'font-normal',
        ROW_STATES,
        LINK_FOCUS,
      ].join(' ')}
    >
      <span className="flex min-w-0 items-center gap-3">
        {icon}
        {label}
      </span>
      <ChevronRight
        className={`size-4 shrink-0 text-text-muted transition-transform ${open ? 'rotate-90' : ''}`}
        aria-hidden="true"
      />
    </button>
  );
}

export interface SetupSidebarProps {
  /** The regrouped navigation (`setupNavFor`). */
  sections: SetupSection[];
  /** `list`: the areas as the page itself, on a phone. */
  variant?: 'menu' | 'list';
  /** An area or app to show open in the list, when the address names one. */
  initialOpen?: string;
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
  return {
    currentSection: pathname === APPS_SUMMARY ? 'aplicaciones' : undefined,
    currentSubGroup: undefined,
  };
}

/**
 * The areas of Setup: the company summary, the task areas and `Aplicaciones`, which nests its
 * summary and the product groups (Sellium, Arconte, VantiOS). Items that do not exist yet are left
 * out. The area of the current page starts open; other open states persist in localStorage.
 */
export function SetupSidebar({ sections, variant = 'menu', initialOpen }: SetupSidebarProps) {
  const pathname = usePathname() ?? '';
  const list = variant === 'list';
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
  // The list opens only what was asked for, and forgets it when left.
  const [listOpen, setListOpen] = useState<Record<string, boolean>>({});

  const isActiveId = (id: string): boolean => id === currentSection || id === currentSubGroup;
  const isOpen = (id: string): boolean => {
    if (list) {
      const asked =
        id === initialOpen ||
        sections.some((s) => s.ID === id && s.groups?.some((g) => g.ID === initialOpen));
      return listOpen[id] ?? asked;
    }
    if (isActiveId(id)) {
      return !(closedVisit.routeKey === routeKey && closedVisit.closed[id]);
    }
    return stored[id] ?? false;
  };
  const toggle = (id: string): void => {
    if (list) {
      setListOpen((prev) => ({ ...prev, [id]: !isOpen(id) }));
      return;
    }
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

  const idBase = list ? 'setup-list' : 'setup-nav';
  const real = (items: SetupItem[]) => items.filter((item) => !item.COMING_SOON);
  const row = list ? 'border-b border-border-subtle py-1 last:border-b-0' : '';
  const pages = (entries: SetupItem[], id: string, open: boolean) => (
    <ul id={id} hidden={!open} className="ml-8 flex flex-col gap-px pb-2 pt-1">
      {entries.map((item) => (
        <SidebarItem key={item.ID} item={item} pathname={pathname} />
      ))}
    </ul>
  );

  return (
    <div
      data-setup-box={list ? '' : undefined}
      className={
        list
          ? 'flex flex-col rounded-xl border border-border-subtle bg-surface px-1 sm:px-2'
          : 'flex flex-col gap-1'
      }
    >
      <div className={row}>
        <SummaryLink
          href={list ? '/setup/resumen' : '/setup'}
          active={!list && COMPANY_SUMMARY.includes(pathname)}
          icon={<ClientMark />}
          chevron={list}
        />
      </div>
      {sections.map((section) => {
        const open = isOpen(section.ID);
        const panelId = `${idBase}-${section.ID}`;
        const button = (
          <GroupButton
            label={section.LABEL}
            icon={<AreaIcon area={section.ID} />}
            open={open}
            panelId={panelId}
            onClick={() => toggle(section.ID)}
          />
        );
        if (section.groups && section.groups.length > 0) {
          const groups = section.groups
            .map((group) => ({ group, entries: real(group.items) }))
            .filter(({ entries }) => entries.length > 0);
          const own = real(section.items);
          if (groups.length === 0 && own.length === 0) return null;
          return (
            <div key={section.ID} className={row}>
              {button}
              <div
                id={panelId}
                hidden={!open}
                className="ml-5 mt-1 flex flex-col gap-1 border-l border-border-subtle pl-2 pb-1"
              >
                <SummaryLink
                  href={APPS_SUMMARY}
                  active={pathname === APPS_SUMMARY}
                  icon={<AreaIcon area="resumen" />}
                  chevron={list}
                />
                {own.map((item) => (
                  <SummaryLink
                    key={item.ID}
                    href={item.HREF as string}
                    label={item.LABEL}
                    active={pathname === item.HREF}
                    icon={<Gauge aria-hidden="true" className="size-5 shrink-0 text-primary" />}
                    chevron={list}
                  />
                ))}
                {groups.map(({ group, entries }) => {
                  const subOpen = isOpen(group.ID);
                  const subListId = `${panelId}-${group.ID}`;
                  return (
                    <nav key={group.ID} aria-label={group.LABEL}>
                      <GroupButton
                        label={group.LABEL}
                        icon={<AppMark app={group.ID as SetupAppId} size={20} />}
                        open={subOpen}
                        panelId={subListId}
                        onClick={() => toggle(group.ID)}
                      />
                      {pages(entries, subListId, subOpen)}
                    </nav>
                  );
                })}
              </div>
            </div>
          );
        }

        const entries = real(section.items);
        if (entries.length === 0) return null;
        return (
          <nav key={section.ID} aria-label={section.LABEL} className={row}>
            {button}
            {pages(entries, panelId, open)}
          </nav>
        );
      })}
    </div>
  );
}
