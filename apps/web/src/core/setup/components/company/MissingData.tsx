import React from 'react';
import type { FieldSpec } from './profile';

/** «Falta cargar»: the optional data still empty; each one opens its window. */
export function MissingData({ fields, onOpen }: { fields: readonly FieldSpec[]; onOpen: (field: FieldSpec) => void }) {
  return (
    <section
      aria-labelledby="h-company-missing"
      data-setup-box=""
      className="space-y-2 rounded-xl border border-border-subtle bg-surface p-4 sm:p-5"
    >
      <h2 id="h-company-missing" className="font-display text-base font-semibold text-primary">
        Falta cargar
      </h2>
      <ul className="divide-y divide-border-subtle">
        {fields.map((field) => (
          <li key={field.id}>
            <button
              type="button"
              onClick={() => onOpen(field)}
              className="flex min-h-14 w-full items-center gap-3 py-2 text-left text-sm text-text-main hover:text-primary focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary"
            >
              <span
                aria-hidden="true"
                className="grid size-8 shrink-0 place-items-center rounded-lg bg-status-warning-soft font-semibold text-status-warning"
              >
                1
              </span>
              {field.row}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
