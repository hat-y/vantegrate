'use client';

import React from 'react';
import type { LucideIcon } from 'lucide-react';

/** The card of a page that has nothing yet: icon, title, what to do and the button that does it. */
export function SetupEmpty({
  icon: Icon,
  title,
  description,
  action,
}: {
  icon: LucideIcon;
  title: string;
  description: string;
  action?: React.ReactNode;
}) {
  return (
    <section data-setup-box="" className="rounded-xl border border-border-subtle bg-surface px-6 py-12 text-center">
      <div className="mx-auto mb-3 flex size-11 items-center justify-center rounded-xl border border-border-subtle bg-surface-workspace text-text-main">
        <Icon className="size-5" aria-hidden="true" />
      </div>
      <h2 className="font-display text-base font-semibold text-primary">{title}</h2>
      <p className="mx-auto mt-2 max-w-[46ch] text-sm text-text-muted">{description}</p>
      {action ? <div className="mt-4 flex justify-center">{action}</div> : null}
    </section>
  );
}
