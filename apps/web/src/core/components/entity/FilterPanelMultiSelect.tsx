'use client';

// «Es alguno de» as a list to tick. The value stays the comma separated list of the criterion.
// It has no scroll of its own: a long list grows inside the panel, which already scrolls.

import React from 'react';

export default function FilterPanelMultiSelect({
  label,
  options,
  value,
  max,
  onChange,
}: {
  label: string;
  options: Array<{ value: string; label: string }>;
  value: string;
  /** Most that can be ticked at once. */
  max?: number;
  onChange: (next: string) => void;
}): React.ReactElement {
  const chosen = new Set(value.split(',').filter(Boolean));
  // In the order of the options; a value that is no longer one of them is dropped.
  const picked = options.filter((o) => chosen.has(o.value)).map((o) => o.value);
  const full = max !== undefined && picked.length >= max;

  return (
    <fieldset className="min-w-0">
      <legend className="sr-only">{label}</legend>
      <div className="rounded-md border border-border-subtle bg-surface py-1">
        {options.map((o) => (
          <label
            key={o.value}
            className="flex min-h-11 min-w-0 cursor-pointer items-center gap-2 px-2.5 py-1 text-sm text-text-main has-[:disabled]:cursor-not-allowed has-[:disabled]:opacity-50 md:min-h-8"
          >
            <input
              type="checkbox"
              checked={chosen.has(o.value)}
              disabled={full && !chosen.has(o.value)}
              onChange={(e) =>
                onChange(
                  options
                    .map((x) => x.value)
                    .filter((v) => (v === o.value ? e.target.checked : picked.includes(v)))
                    .join(','),
                )
              }
              className="h-4 w-4 shrink-0 accent-primary focus-visible:ring-2 focus-visible:ring-primary/40"
            />
            <span className="min-w-0 break-words">{o.label}</span>
          </label>
        ))}
      </div>
      {full && options.length > picked.length ? (
        <p className="mt-1 text-xs text-text-muted">Podés elegir hasta {max}.</p>
      ) : null}
    </fieldset>
  );
}
