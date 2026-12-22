import React from 'react';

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
