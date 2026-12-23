'use client';

import React, { useId } from 'react';

/** One option of a window as a card: a box or a circle, its name and, under it, what it brings. */
export function OptionCard({
  type,
  name,
  label,
  line,
  checked,
  onChange,
}: {
  type: 'checkbox' | 'radio';
  name?: string;
  label: string;
  line?: string | null;
  checked: boolean;
  onChange: () => void;
}) {
  const id = useId();
  return (
    <label className="flex min-h-14 cursor-pointer items-center gap-3 rounded-lg border border-border-subtle px-4 py-3 hover:border-border-strong has-[:checked]:border-primary has-[:checked]:bg-primary-soft">
      <input
        type={type}
        name={name}
        checked={checked}
        onChange={onChange}
        aria-labelledby={`${id}-label`}
        aria-describedby={line ? `${id}-line` : undefined}
        className="size-5 shrink-0 accent-primary"
      />
      <span className="min-w-0">
        <span id={`${id}-label`} className="block text-base text-text-main [overflow-wrap:anywhere]">
          {label}
        </span>
        {line ? (
          <span id={`${id}-line`} className="block max-w-[56ch] text-sm text-text-muted">
            {line}
          </span>
        ) : null}
      </span>
    </label>
  );
}
