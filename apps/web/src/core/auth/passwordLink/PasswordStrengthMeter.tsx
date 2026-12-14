import React from 'react';
import {
  LEVEL_NAMES,
  MIN_PASSWORD_LEVEL,
  isPasswordAcceptable,
  strengthAdvice,
  type PasswordStrength,
} from '../passwordStrength';

const FILLED = [
  'bg-status-danger',
  'bg-status-warning',
  'bg-status-info',
  'bg-sellium-strong',
  'bg-status-success',
] as const;

/**
 * Strength bar of a new password (user-onboarding S6): five segments that fill with the level,
 * the level name and a hint that is announced politely as it changes. The save button of the
 * form stays disabled until {@link isPasswordAcceptable}.
 */
export function PasswordStrengthMeter({
  strength,
  clientName,
  hintId,
}: {
  strength: PasswordStrength;
  clientName?: string;
  hintId: string;
}) {
  const empty = strength.length === 0;
  const label = empty ? 'Sin contraseña' : LEVEL_NAMES[strength.level];
  const filled = empty ? 0 : strength.level + 1;
  const ok = isPasswordAcceptable(strength);
  return (
    <div className="mt-2">
      <div
        role="meter"
        aria-label="Fortaleza de la contraseña"
        aria-valuemin={0}
        aria-valuemax={4}
        aria-valuenow={empty ? 0 : strength.level}
        aria-valuetext={label}
        className="grid grid-cols-5 gap-1"
      >
        {FILLED.map((tone, i) => (
          <i
            key={tone}
            aria-hidden="true"
            className={`h-1.5 rounded-sm transition-colors ${i < filled ? FILLED[strength.level] : 'bg-border-subtle'}`}
          />
        ))}
      </div>
      <div className="mt-1.5 flex justify-between gap-2 text-[13px]">
        <span>
          Fortaleza: <span className="font-bold">{empty ? '—' : label}</span>
        </span>
        <span className="text-text-muted">Mínimo para guardar: {LEVEL_NAMES[MIN_PASSWORD_LEVEL]}</span>
      </div>
      <p
        id={hintId}
        aria-live="polite"
        className={`mt-2 text-[13px] leading-snug ${ok ? 'text-status-success' : 'text-text-muted'}`}
      >
        {strengthAdvice(strength, clientName)}
      </p>
    </div>
  );
}
