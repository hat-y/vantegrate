import React from 'react';

/** Placeholders as tall as the content, so nothing moves when the data arrives. */
function Skeleton({ label, blocks }: { label: string; blocks: string[] }) {
  return (
    <div aria-busy="true" className="space-y-5">
      <p className="sr-only">{label}</p>
      {blocks.map((height, i) => (
        <div
          key={i}
          aria-hidden="true"
          className={`animate-pulse rounded-xl border border-border-subtle bg-surface motion-reduce:animate-none ${height}`}
        />
      ))}
    </div>
  );
}

export const ListSkeleton = () => <Skeleton label="Cargando casillas…" blocks={['h-44', 'h-80']} />;
export const MailboxSkeleton = () => <Skeleton label="Cargando la casilla…" blocks={['h-28', 'h-44', 'h-44']} />;
