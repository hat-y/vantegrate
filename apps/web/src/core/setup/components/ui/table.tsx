import React from 'react';

/**
 * One text/layout contract for every table and list of the Setup (S16):
 * names left-aligned, headers on one line (never below 12px), numbers right-aligned with tabular
 * figures, long text truncated or clamped with the full text still readable (title + screen readers),
 * and fixed column widths so the name column takes the free space.
 */

/** `<table>` with fixed layout: widths come from `<colgroup>` (`setupCol`). */
export const setupTable = 'w-full table-fixed border-collapse text-left text-sm';
/** Header cell: one line, left-aligned, 12px caption. */
export const setupTh = 'overflow-hidden text-ellipsis whitespace-nowrap px-3 py-2 text-left text-xs font-medium tracking-wide text-text-muted';
/** Numeric header cell: right-aligned. */
export const setupThNum = `${setupTh} !text-right`;
/** Body cell. */
export const setupTd = 'min-w-0 px-3 py-3 align-middle text-left text-text-muted';
/** Numeric body cell: right-aligned, tabular figures, never wraps. */
export const setupTdNum = 'whitespace-nowrap px-3 py-3 text-right align-middle tabular-nums text-text-main';
/** Row-actions cell: fixed width, right-aligned. */
export const setupTdActions = 'whitespace-nowrap px-3 py-3 text-right align-middle';
/** Row header cell (the name): left-aligned, takes the free space. */
export const setupTdName = 'min-w-0 px-3 py-3 text-left align-middle font-medium text-text-main';
/** Width classes for `<col>`. */
export const setupCol = {
  menu: 'w-[4rem]',
  actions: 'w-[6rem]',
  actions2: 'w-[13rem]',
  number: 'w-[5.5rem]',
  status: 'w-[6.5rem]',
  date: 'w-[10rem]',
  check: 'w-10',
  apps: 'w-[9rem]',
  groups: 'w-[9rem]',
  email: 'w-[14rem]',
  desc: 'w-[24%]',
} as const;

// A grant key (`setup:manage`, `tool.x:execute`, `app.sellium:visible`) is a technical detail (S13).
const TECHNICAL = /\b[a-z][a-z0-9_]*:[a-z*][a-z0-9_*]*|\b(?:tool|app|tab)\.[a-z0-9_-]+/i;

/** A description fit for a list: empty or technical text becomes `null` (the cell shows «—»). */
export function plainDescription(text: string | null | undefined): string | null {
  const t = (text ?? '').trim();
  if (!t || TECHNICAL.test(t)) return null;
  return t;
}

/**
 * Text in a cell. `lines={1}` truncates with an ellipsis, `lines={2}` clamps to two lines; either way it
 * wraps only at word boundaries (a single over-long word is broken as a last resort) and the full text
 * stays available through `title`.
 */
export function CellText({
  text,
  lines = 1,
  className = '',
  mono = false,
}: {
  text: string;
  lines?: 1 | 2;
  className?: string;
  mono?: boolean;
}) {
  const clamp = lines === 1 ? 'block truncate' : 'line-clamp-2 break-words';
  return (
    <span title={text} className={`min-w-0 ${clamp} ${mono ? 'font-mono' : ''} ${className}`.trim()}>
      {text}
    </span>
  );
}
