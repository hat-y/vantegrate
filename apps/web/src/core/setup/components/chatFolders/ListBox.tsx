'use client';

import React from 'react';
import { Plus } from 'lucide-react';

/** The rows of one list of the page, with «Agregar …» as its last row. */
export function ListBox({
  empty,
  add,
  children,
}: {
  /** Said instead of the rows when there are none. */
  empty?: string;
  add?: { label: string; onClick: () => void };
  children: React.ReactNode;
}) {
  return (
    <div>
      {empty ? <p className="max-w-[56ch] text-sm text-text-muted">{empty}</p> : null}
      <ul className="divide-y divide-border-subtle">{children}</ul>
      {add ? (
        <div className="mt-2 border-t border-border-subtle pt-2">
          <button
            type="button"
            onClick={add.onClick}
            className="-mx-2 inline-flex min-h-11 items-center gap-2 rounded-lg px-2 text-sm font-semibold text-primary hover:bg-surface-alt focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary sm:min-h-9"
          >
            <Plus className="size-4" aria-hidden="true" />
            {add.label}
          </button>
        </div>
      ) : null}
    </div>
  );
}

export function ListRow({
  label,
  muted = false,
  title,
  detail,
  aside,
  menu,
}: {
  /** Accessible name of the row. */
  label: string;
  muted?: boolean;
  title: React.ReactNode;
  detail?: string;
  aside?: string;
  menu?: React.ReactNode;
}) {
  return (
    <li aria-label={label} className="flex min-h-14 items-center gap-3 py-2">
      <div className="flex min-w-0 flex-1 flex-col sm:flex-row sm:items-center sm:gap-3">
        <div className="min-w-0 flex-1">
          <div className={`text-base ${muted ? 'text-text-muted' : 'text-text-main'}`}>{title}</div>
          {detail ? <p className="text-sm text-text-muted [overflow-wrap:anywhere]">{detail}</p> : null}
        </div>
        {aside ? (
          <span className="text-sm text-text-muted [overflow-wrap:anywhere] sm:max-w-[40%] sm:shrink-0">{aside}</span>
        ) : null}
      </div>
      {menu}
    </li>
  );
}
