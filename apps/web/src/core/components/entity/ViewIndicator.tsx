'use client';

/**
 * Says that what is on screen is not what the saved view says, and offers to save it or to go back.
 * Nothing shows while they are the same.
 */

import { useEffect, useRef } from 'react';
import { SECTION_BUTTON } from './RecordSection';
import type { ViewSaveStatus } from '@/core/types/viewPreferences';

export interface ViewIndicatorProps {
  /** The person has a saved view of this list. */
  saved: boolean;
  differs: boolean;
  status: ViewSaveStatus;
  errorMessage: string | null;
  onSave: () => void;
  onReset: () => void;
}

export default function ViewIndicator({ saved, differs, status, errorMessage, onSave, onReset }: ViewIndicatorProps) {
  const done = status === 'saved' && !differs;
  const said = useRef<HTMLSpanElement | null>(null);
  // The button that saved goes away: the focus stays on what says it did.
  useEffect(() => {
    if (done && document.activeElement === document.body) said.current?.focus();
  }, [done]);

  if (!differs && !done) return null;

  return (
    <div
      data-testid="view-changes"
      className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-border-subtle pt-2 text-sm text-text-muted"
    >
      {done ? (
        <span ref={said} tabIndex={-1} role="status">
          Vista guardada.
        </span>
      ) : (
        <>
          <span role="status">
            {saved
              ? 'Lo que ves es distinto de tu vista guardada.'
              : 'Podés guardar estas columnas, filtros y orden como tu vista.'}
          </span>
          <button type="button" className={SECTION_BUTTON} disabled={status === 'saving'} onClick={onSave}>
            {status === 'saving' ? 'Guardando…' : saved ? 'Guardar cambios' : 'Guardar vista'}
          </button>
          {saved ? (
            <button type="button" className={SECTION_BUTTON} onClick={onReset}>
              Volver a la vista
            </button>
          ) : null}
          {errorMessage ? (
            <span role="alert" className="text-status-danger">
              {errorMessage}
            </span>
          ) : null}
        </>
      )}
    </div>
  );
}
