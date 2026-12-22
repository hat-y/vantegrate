'use client';

import React, { useState } from 'react';
import { FIELD_INPUT_CLASS, FIELD_LABEL_CLASS } from './PasswordLinkCard';

/** Password input with a «Mostrar / Ocultar» toggle (touch target >= 44 px). */
export function PasswordField({
  id,
  label,
  value,
  onChange,
  autoComplete,
  describedBy,
  invalid,
  placeholder,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
  autoComplete: 'current-password' | 'new-password';
  describedBy?: string;
  invalid?: boolean;
  placeholder?: string;
}) {
  const [visible, setVisible] = useState(false);
  return (
    <div>
      <label htmlFor={id} className={FIELD_LABEL_CLASS}>
        {label}
      </label>
      <div className="relative">
        <input
          id={id}
          type={visible ? 'text' : 'password'}
          autoComplete={autoComplete}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          aria-describedby={describedBy}
          aria-invalid={invalid ? 'true' : undefined}
          placeholder={placeholder}
          className={`${FIELD_INPUT_CLASS} pr-21`}
          required
        />
        <button
          type="button"
          onClick={() => setVisible((v) => !v)}
          aria-pressed={visible}
          aria-label={visible ? 'Ocultar contraseña' : 'Mostrar contraseña'}
          className="absolute inset-y-0 right-0.5 my-auto h-11 min-w-11 sm:h-9 rounded-md px-2.5 text-[13px] font-semibold text-text-main hover:bg-border-subtle focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
        >
          {visible ? 'Ocultar' : 'Mostrar'}
        </button>
      </div>
    </div>
  );
}
