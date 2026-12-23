import React from 'react';

/** One option of a choice, with its circle always drawn. Stack them inside a `role="radiogroup"`. */
export function SetupRadio({
  name,
  value,
  checked,
  onChange,
  label,
  hint,
}: {
  name: string;
  value: string;
  checked: boolean;
  onChange: () => void;
  label: string;
  hint?: React.ReactNode;
}) {
  return (
    <label className="flex min-h-11 cursor-pointer items-start gap-3 border-t border-border-subtle py-3 first:border-t-0 first:pt-0 last:pb-0">
      <input
        type="radio"
        name={name}
        value={value}
        checked={checked}
        onChange={onChange}
        className="mt-0.5 size-5 shrink-0 accent-primary"
      />
      <span className="min-w-0">
        <span className="block text-base text-text-main">{label}</span>
        {hint ? <span className="block max-w-[56ch] text-sm text-text-muted">{hint}</span> : null}
      </span>
    </label>
  );
}
