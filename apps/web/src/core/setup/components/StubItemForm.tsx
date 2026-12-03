'use client';

import React from 'react';
import Link from 'next/link';
import type { SetupItem, SetupSection } from '../types';
import { breadcrumbGroupLabel } from '../hierarchy';

export interface StubItemFormProps {
  section: SetupSection;
  item: SetupItem;
}

/**
 * Placeholder form for setup items that don't have a real
 * configuration surface yet.
 *
 * Renders the same visual scaffolding as a real form (breadcrumbs,
 * title, description, a body card) so the user can see what the page
 * will look like, and clearly marks itself as "Pronto" so the user
 * doesn't think the controls are wired to anything.
 *
 * The real implementation for each item will replace this stub with a
 * dedicated form component (see `AgentConfigForm` for the pattern).
 */
export function StubItemForm({ section, item }: StubItemFormProps) {
  const groupLabel = breadcrumbGroupLabel(section, item.ID);

  return (
    <div className="space-y-6">
      <header>
        <nav className="text-xs text-text-muted mb-2" aria-label="Migas">
          <Link href="/setup" className="hover:text-primary">
            Configuración
          </Link>
          <span className="mx-1.5">/</span>
          <Link
            href={`/setup/${section.ID}`}
            className="hover:text-primary"
          >
            {section.LABEL}
          </Link>
          {groupLabel ? (
            <>
              <span className="mx-1.5">/</span>
              <span className="text-text-muted">{groupLabel}</span>
            </>
          ) : null}
          <span className="mx-1.5">/</span>
          <span className="text-text-main font-semibold">{item.LABEL}</span>
        </nav>
        <div className="flex items-center gap-3">
          <h1 className="font-display text-2xl font-bold text-text-main">
            {item.LABEL}
          </h1>
          <span className="rounded-sm bg-surface-alt px-1.5 py-0.5 text-[11px] font-semibold text-text-muted">
            Pronto
          </span>
        </div>
        <p className="mt-1 text-sm text-text-muted max-w-2xl">
          {item.DESCRIPTION}
        </p>
      </header>

      <div className="bg-surface border border-dashed border-border-subtle rounded-xl p-8 text-center">
        <div className="mx-auto w-12 h-12 rounded-full bg-surface-alt flex items-center justify-center mb-3">
          <svg
            className="w-6 h-6 text-text-muted"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={2}
            aria-hidden="true"
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z"
            />
          </svg>
        </div>
        <h2 className="text-sm font-semibold text-text-main">
          Esta sección está en construcción
        </h2>
        <p className="mt-1 text-xs text-text-muted max-w-md mx-auto">
          Vamos a sumar la configuración de {item.LABEL.toLowerCase()} en
          una iteración siguiente. Por ahora reservamos el lugar en la
          navegación.
        </p>
      </div>
    </div>
  );
}
