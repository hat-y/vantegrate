import React from 'react';
import type { AdminAppDto } from '@vantegrate/api-types';
import { CompanyAppMark } from './marks';

/** «Así se ve arriba»: only what the menu can show (the server leaves out the rest). */
export function MenuPreview({ app }: { app: AdminAppDto }) {
  const visible = app.tabs.filter((tab) => tab.isActive && tab.licensed && tab.objectActive !== false);
  const unseen = !app.licensed
    ? 'Esta app no está contratada: nadie la ve en el menú de arriba.'
    : !app.isActive
      ? 'Esta app está oculta: nadie la ve en el menú de arriba.'
      : visible.length === 0
        ? 'Esta app no tiene pantallas para mostrar.'
        : null;
  return (
    <section
      aria-labelledby="h-menu-preview"
      data-setup-box=""
      className="space-y-4 rounded-xl border border-border-subtle bg-surface p-4 sm:p-5"
    >
      <h2 id="h-menu-preview" className="font-display text-base font-semibold text-primary">
        Así se ve arriba
      </h2>
      {unseen ? (
        <p className="text-sm text-text-muted">{unseen}</p>
      ) : (
        <>
          <div className="space-y-3 rounded-lg bg-surface-alt p-4">
            <p className="flex items-center gap-2 text-sm font-semibold text-text-main">
              <CompanyAppMark slug={app.slug} label={app.label} />
              <span className="min-w-0 [overflow-wrap:anywhere]">{app.label}</span>
            </p>
            <ul className="flex flex-wrap gap-2">
              {visible.map((tab) => (
                <li
                  key={tab.slug}
                  className="max-w-full rounded-md border border-border-subtle bg-surface px-2 py-1 text-xs text-text-main [overflow-wrap:anywhere]"
                >
                  {tab.label}
                </li>
              ))}
            </ul>
          </div>
          <p className="text-sm text-text-muted">Cada persona ve solo las pantallas que le permite su conjunto.</p>
        </>
      )}
    </section>
  );
}
