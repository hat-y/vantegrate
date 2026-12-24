'use client';

import React from 'react';
import { SetupField, setupInput } from '@/core/setup/components/ui';
import type { DetailErrors, DetailsDraft } from './details';

/** Name, job title and phone: the same fields in «Mi perfil» and in the window of Usuarios. */
export function DetailsFields({
  id,
  draft,
  errors,
  own = false,
  onChange,
}: {
  id: string;
  draft: DetailsDraft;
  errors: DetailErrors;
  /** The person edits their own: the browser may offer what it knows of them. */
  own?: boolean;
  onChange: (patch: Partial<DetailsDraft>) => void;
}) {
  const input = (field: keyof DetailsDraft, autoComplete: string, type = 'text') => {
    const Input = (aria: object) => (
      <input
        {...aria}
        type={type}
        autoComplete={own ? autoComplete : 'off'}
        value={draft[field]}
        onChange={(e) => onChange({ [field]: e.target.value })}
        className={setupInput}
      />
    );
    return Input;
  };
  return (
    <>
      <SetupField id={`${id}-displayName`} label="Nombre" error={errors.displayName}>
        {input('displayName', 'name')}
      </SetupField>
      <SetupField id={`${id}-jobTitle`} label="Cargo (opcional)" error={errors.jobTitle}>
        {input('jobTitle', 'organization-title')}
      </SetupField>
      <SetupField id={`${id}-phone`} label="Teléfono (opcional)" error={errors.phone}>
        {input('phone', 'tel', 'tel')}
      </SetupField>
    </>
  );
}

/** Takes the keyboard to the first field with an error. */
export function focusFirstError(id: string, errors: DetailErrors) {
  const first = (['displayName', 'jobTitle', 'phone'] as const).find((f) => errors[f]);
  if (first) document.getElementById(`${id}-${first}`)?.focus();
}
