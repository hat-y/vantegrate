'use client';

import React from 'react';
import Link from 'next/link';
import { SetupSection, setupBtn } from '../ui';

/** A titled box of a summary, with an optional link next to its title. */
export function HomeBox({
  id,
  title,
  link,
  children,
}: {
  id: string;
  title: string;
  link?: { href: string; label: string };
  children: React.ReactNode;
}) {
  return (
    <SetupSection
      id={id}
      title={title}
      actions={
        link ? (
          <Link
            href={link.href}
            className="-my-3 inline-flex min-h-11 items-center text-sm font-semibold text-primary underline decoration-vantios-arc decoration-2 underline-offset-4 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary sm:my-0 sm:min-h-6"
          >
            {link.label}
          </Link>
        ) : undefined
      }
    >
      {children}
    </SetupSection>
  );
}

export function HomeRows({ children }: { children: React.ReactNode }) {
  return <ul className="divide-y divide-border-subtle">{children}</ul>;
}

export function HomeRow({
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

/** Three rows of placeholder, the height of what comes. */
export function HomeSkeleton() {
  return (
    <div aria-busy="true" className="space-y-2">
      <span className="sr-only">Cargando…</span>
      {[0, 1, 2].map((row) => (
        <div key={row} className="h-14 animate-pulse rounded-lg bg-surface-alt" />
      ))}
    </div>
  );
}

export function HomeNote({ children }: { children: React.ReactNode }) {
  return <p className="text-sm text-text-muted">{children}</p>;
}

export function HomeFailure({ message, busy, onRetry }: { message: string; busy: boolean; onRetry: () => void }) {
  return (
    <div className="space-y-2">
      <p role="alert" className="text-sm text-status-danger">
        {message}
      </p>
      <button type="button" className={setupBtn} disabled={busy} onClick={onRetry}>
        Reintentar
      </button>
    </div>
  );
}
