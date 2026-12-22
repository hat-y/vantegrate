'use client';

import React from 'react';
import { SetupSection } from '@/core/setup/components/ui';

/** The VantiOS pages use the controls of Setup; these are only their local names. */
export {
  setupBtn as btn,
  setupBtnPrimary as btnPrimary,
  setupInput as inputClass,
  SetupField as Field,
  SetupSwitch as Switch,
  SwitchRow,
} from '@/core/setup/components/ui';

/** The surface of a card that is not a `Section` (figures, filters, tables). */
export const cardClass = 'rounded-xl border border-border-subtle bg-surface p-5';
export const sectionClass = `space-y-4 ${cardClass}`;

export function Section({
  id,
  title,
  description,
  children,
  aside,
}: {
  id: string;
  title: string;
  description?: string;
  children: React.ReactNode;
  aside?: React.ReactNode;
}) {
  return (
    <SetupSection id={id} title={title} hint={description} actions={aside}>
      {children}
    </SetupSection>
  );
}
