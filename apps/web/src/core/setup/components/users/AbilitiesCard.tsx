'use client';

import React, { useId, useState } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import type { AppAbilities } from '../../users/abilities';

const upperFirst = (s: string) => (s ? s[0]!.toUpperCase() + s.slice(1) : s);

/** «Qué puede hacer»: one compact, collapsible card with a block per app, in plain words. */
export function AbilitiesCard({ apps, loading }: { apps: AppAbilities[] | null; loading: boolean }) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const names = apps?.map((a) => a.app) ?? [];
  const summary = loading
    ? 'Calculando lo que puede hacer…'
    : names.length === 0
      ? 'Todavía no puede hacer nada.'
      : `${names.join(', ')} · tocá para ver el detalle.`;

  return (
    <section aria-labelledby="h-que-puede" className="rounded-xl border border-border-subtle bg-surface p-5">
      <h2 id="h-que-puede" className="font-display text-xl font-semibold text-text-main">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={panelId}
          onClick={() => setOpen((v) => !v)}
          className="flex items-center gap-2 rounded text-left"
        >
          Qué puede hacer
          <ChevronDown
            aria-hidden="true"
            className={`size-4 text-text-muted transition-transform ${open ? 'rotate-180' : ''}`}
          />
        </button>
      </h2>
      <p className="mt-1 text-sm text-text-muted">{summary}</p>
      <div id={panelId} hidden={!open} className="mt-4">
        {apps && apps.length > 0 ? (
          <div className="grid gap-4 min-[1180px]:grid-cols-2 2xl:grid-cols-3">
            {apps.map((app) => (
              <div key={app.app}>
                <h3 className="mb-1.5 font-display text-sm font-semibold text-text-main">{app.app}</h3>
                <ul className="space-y-1.5">
                  {app.lines.map((line) => {
                    const rest = line.title
                      .split(' · ')
                      .slice(app.app === 'Datos' ? 0 : 1)
                      .join(' · ');
                    const parts = line.parts.map((p) => p.text).join(', ');
                    return (
                      <li key={line.title} className="flex items-start gap-2 text-sm text-text-main">
                        <Check aria-hidden="true" className="mt-0.5 size-3.5 shrink-0 text-primary" />
                        <span>{rest ? `${rest} · ${parts}.` : `${upperFirst(parts)}.`}</span>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))}
          </div>
        ) : (
          <p className="text-sm text-text-muted">Todavía no puede hacer nada en la plataforma.</p>
        )}
      </div>
    </section>
  );
}
