'use client';

import React from 'react';
import Link from 'next/link';

/** Rows of a box: an icon or initials, a title, its detail and a short text on the right. */
export function SetupRows({ children }: { children: React.ReactNode }) {
  return <ul className="divide-y divide-border-subtle">{children}</ul>;
}

export function SetupRow({
  lead,
  title,
  detail,
  aside,
  href,
}: {
  lead: React.ReactNode;
  title: string;
  detail: string;
  aside?: string;
  href?: string;
}) {
  const body = (
    <>
      <span className="grid size-8 shrink-0 place-items-center">{lead}</span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm text-text-main">{title}</span>
        <span className="block text-sm text-text-muted [overflow-wrap:anywhere]">{detail}</span>
      </span>
      {aside ? <span className="shrink-0 text-sm text-text-muted">{aside}</span> : null}
    </>
  );
  const row = 'flex min-h-14 items-center gap-3 py-2';
  return (
    <li>
      {href ? (
        <Link
          href={href}
          className={`${row} rounded-lg hover:bg-surface-workspace/60 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary`}
        >
          {body}
        </Link>
      ) : (
        <div className={row}>{body}</div>
      )}
    </li>
  );
}

/** The initials of a person, in place of a photo. */
export function SetupInitials({ name }: { name: string }) {
  return (
    <span
      aria-hidden="true"
      className="grid size-8 place-items-center rounded-full bg-primary-soft text-xs font-semibold text-primary"
    >
      {name
        .split(/\s+/)
        .slice(0, 2)
        .map((word) => word.charAt(0).toUpperCase())
        .join('')}
    </span>
  );
}
