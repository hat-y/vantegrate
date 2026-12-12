'use client';

import React from 'react';
import type { VantiosFieldDiffDto } from '@vantegrate/api-types';

/**
 * What changed, field by field: removed lines struck through, added lines highlighted. The
 * kind is also said in text (screen readers) so colour is never the only signal.
 */
export function DiffView({ fields, id }: { fields: VantiosFieldDiffDto[]; id?: string }) {
  const changed = fields.filter((f) => f.changed);
  if (changed.length === 0) {
    return (
      <p id={id} className="text-sm text-text-muted">
        Sin cambios.
      </p>
    );
  }
  return (
    <div id={id} className="space-y-3 rounded-lg border border-border-subtle bg-surface-alt p-3">
      {changed.map((field) => (
        <div key={field.field}>
          <p className="text-xs font-semibold uppercase tracking-wide text-text-muted">{field.label}</p>
          <ul className="mt-1 space-y-0.5 font-mono text-xs">
            {field.lines.map((line, i) => {
              if ((line.kind as string) === 'removed') {
                return (
                  <li key={i} className="rounded bg-status-danger/10 px-2 py-0.5 text-status-danger">
                    <span className="sr-only">Quitado: </span>
                    <del>{line.text}</del>
                  </li>
                );
              }
              if ((line.kind as string) === 'added') {
                return (
                  <li key={i} className="rounded bg-status-success/10 px-2 py-0.5 text-status-success">
                    <span className="sr-only">Agregado: </span>
                    <ins className="no-underline">{line.text}</ins>
                  </li>
                );
              }
              return (
                <li key={i} className="px-2 py-0.5 text-text-muted">
                  {line.text || ' '}
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </div>
  );
}
