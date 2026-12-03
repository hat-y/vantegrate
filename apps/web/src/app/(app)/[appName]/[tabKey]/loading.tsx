import React from 'react';

/**
 * Loading skeleton for the dynamic [appName]/[tabKey] route.
 *
 * Next.js renders this component as the route's `children` while the
 * server is preparing the page. The wrapping AppShell layout already
 * provides the workspace tab bar + main panel scaffold; this skeleton
 * only fills the panel with 12 animate-pulse blocks (matching the
 * typical "title + list" layout of the registered components).
 *
 * A polite aria-live region announces "Cargando pestaña..." in Spanish
 * so screen-reader users hear the loading state without the announcement
 * interrupting their flow.
 */
export default function Loading(): React.ReactElement {
  // 12 skeleton lines, widths vary between 55% and 95% for visual rhythm
  // so the placeholder doesn't look like a flat bar of identical stripes.
  const lines = Array.from({ length: 12 }, (_, i) => 55 + ((i * 7) % 40));

  return (
    <div
      role="status"
      aria-live="polite"
      aria-label="Cargando pestaña"
      className="space-y-4"
    >
      {/* Visually-hidden copy so screen readers announce the loading state. */}
      <span className="sr-only">Cargando pestaña...</span>

      {/* Top heading-area placeholder (~64 px tall to match the bar height). */}
      <div className="h-16 bg-surface-alt animate-pulse rounded w-2/3" />

      {/* 12-line content skeleton. */}
      <div className="space-y-2">
        {lines.map((widthPct, i) => (
          <div
            key={i}
            className="h-4 bg-surface-alt animate-pulse rounded"
            style={{ width: `${widthPct}%` }}
          />
        ))}
      </div>
    </div>
  );
}