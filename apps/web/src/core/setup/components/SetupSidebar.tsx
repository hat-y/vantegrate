'use client';

import React from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type { SetupItem, SetupSection } from '../types';

const LINK_FOCUS =
  'focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary';

function isActive(pathname: string, href: string): boolean {
  return pathname === href || pathname.startsWith(`${href}/`);
}

function SidebarItem({ item, pathname }: { item: SetupItem; pathname: string }) {
  if (item.COMING_SOON || !item.HREF) {
    return (
      <li>
        <span
          aria-disabled="true"
          className="flex items-center justify-between gap-2 rounded-lg px-3 py-2 text-sm text-text-muted"
        >
          <span className="min-w-0 truncate">{item.LABEL}</span>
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
        aria-current={active ? 'page' : undefined}
        className={[
          'block rounded-lg px-3 py-2 text-sm transition-colors',
          LINK_FOCUS,
          active
            ? 'bg-primary/10 font-semibold text-primary'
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
}

/**
 * Sidebar of /setup: one heading per task area and its items, no icons. While searching it keeps
 * only the items Quick Find matched (so «Próximamente» rows disappear).
 */
export function SetupSidebar({ sections, matchedItemKeys, searchActive = false }: SetupSidebarProps) {
  const pathname = usePathname() ?? '';
  return (
    <div className="flex flex-col gap-4">
      {sections.map((group) => {
        const items = group.items.filter((item) =>
          searchActive ? matchedItemKeys.has(`${group.ID}/${item.ID}`) : true,
        );
        if (items.length === 0) return null;
        return (
          <nav key={group.ID} aria-label={group.LABEL}>
            <h2 className="px-3 pb-1 text-xs font-semibold uppercase tracking-wide text-text-muted">
              {group.LABEL}
            </h2>
            <ul className="flex flex-col gap-px">
              {items.map((item) => (
                <SidebarItem key={item.ID} item={item} pathname={pathname} />
              ))}
            </ul>
          </nav>
        );
      })}
    </div>
  );
}
