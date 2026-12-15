'use client';

import React, { useState } from 'react';
import { SetupSection, setupBtn, setupBtnPrimary } from '../ui';

const selectClass =
  'min-h-11 min-w-48 max-w-full rounded-lg border border-border-subtle bg-surface px-3 py-1.5 text-sm text-text-main focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary disabled:cursor-not-allowed disabled:opacity-60 sm:min-h-9';

export interface ExceptionsSectionProps {
  /** Grant keys the draft takes away. */
  mutes: string[];
  /** Grant keys the included sets give that are not an exception yet. */
  candidates: string[];
  phraseOf: (key: string) => string;
  loading: boolean;
  failed: boolean;
  failedMessage?: string;
  onAdd: (key: string) => void;
  onRemove: (key: string) => void;
}

/** «Excepciones»: permissions the group takes away even if an included set has them. */
export function ExceptionsSection({
  mutes,
  candidates,
  phraseOf,
  loading,
  failed,
  failedMessage,
  onAdd,
  onRemove,
}: ExceptionsSectionProps) {
  const [choice, setChoice] = useState('');
  const options = candidates
    .map((key) => ({ key, phrase: phraseOf(key) }))
    .sort((a, b) => a.phrase.localeCompare(b.phrase, 'es'));
  const pick = options.some((o) => o.key === choice) ? choice : (options[0]?.key ?? '');

  return (
    <SetupSection
      id="excepciones"
      title="Excepciones"
      hint="Permisos que este grupo no da, aunque algún conjunto incluido los tenga."
    >
      {failed ? (
        <p role="alert" className="text-sm text-status-danger">
          {failedMessage ?? 'No se pudieron cargar las excepciones del grupo.'}
        </p>
      ) : loading ? (
        <p className="text-sm text-text-muted">Cargando excepciones…</p>
      ) : (
        <>
          {mutes.length === 0 ? (
            <p className="text-sm text-text-muted">Este grupo no tiene excepciones.</p>
          ) : (
            <ul className="divide-y divide-border-subtle">
              {mutes.map((key) => (
                <li key={key} className="flex flex-wrap items-center justify-between gap-3 py-2">
                  <span className="text-sm font-semibold text-text-main" title={key}>
                    {phraseOf(key)}
                  </span>
                  <button
                    type="button"
                    className={`${setupBtn} text-status-danger`}
                    aria-label={`Quitar excepción «${phraseOf(key)}»`}
                    onClick={() => onRemove(key)}
                  >
                    Quitar
                  </button>
                </li>
              ))}
            </ul>
          )}
          <div className="flex flex-wrap items-end gap-2">
            <div>
              <label htmlFor="psg-add-exception" className="mb-1 block text-sm font-semibold text-text-main">
                Permiso que quitan
              </label>
              <select
                id="psg-add-exception"
                value={pick}
                onChange={(e) => setChoice(e.target.value)}
                disabled={options.length === 0}
                className={selectClass}
              >
                {options.length === 0 ? (
                  <option value="">Los conjuntos incluidos no tienen más permisos para quitar</option>
                ) : (
                  options.map((o) => (
                    <option key={o.key} value={o.key} title={o.key}>
                      {o.phrase}
                    </option>
                  ))
                )}
              </select>
            </div>
            <button
              type="button"
              className={setupBtnPrimary}
              disabled={!pick}
              onClick={() => {
                onAdd(pick);
                setChoice('');
              }}
            >
              Agregar excepción
            </button>
          </div>
        </>
      )}
    </SetupSection>
  );
}
