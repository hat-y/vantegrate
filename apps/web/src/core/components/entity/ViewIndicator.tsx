'use client';

/**
 * What the list says about the saved view: that its filters are on screen, that what is seen
 * differs from it, and the ways to save it, go back to it or take it away.
 */

import { useEffect, useRef } from 'react';
import { SECTION_BUTTON } from './RecordSection';
import type { ViewSaveStatus } from '@/core/types/viewPreferences';

export interface ViewIndicatorProps {
  /** The person has a saved view of this list. */
  saved: boolean;
  /** The filters on screen are the view's. */
  fromView: boolean;
  differs: boolean;
  /** Something that differs would be stored. */
  canSave: boolean;
  /** Reached by a link, whose filters are never stored. */
  linked: boolean;
  status: ViewSaveStatus;
  errorMessage: string | null;
  onSave: () => void;
  onReset: () => void;
  onRemove: () => void;
}

const TEXT_BUTTON =
  'min-h-11 rounded px-1 text-xs font-medium text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 sm:min-h-7';

export default function ViewIndicator(props: ViewIndicatorProps) {
  const { saved, fromView, differs, canSave, linked, status, errorMessage, onSave, onReset, onRemove } = props;
  const done = status === 'saved' && !(differs && canSave);
  const said = useRef<HTMLSpanElement | null>(null);
  // The button that saved goes away: the focus stays on what says it did.
  useEffect(() => {
    if (done && document.activeElement === document.body) said.current?.focus();
  }, [done]);

  if (!saved && !differs && !done) return null;

  const remove = saved ? (
    <button type="button" className={TEXT_BUTTON} onClick={onRemove}>
      Quitar vista
    </button>
  ) : null;

  return (
    <div
      data-testid="view-state"
      className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-border-subtle pt-2 text-sm text-text-muted"
    >
      {done ? (
        <span ref={said} tabIndex={-1} role="status">
          Vista guardada.
        </span>
      ) : saved && (fromView || !differs) ? (
        <span className="text-xs">{fromView ? 'Filtros de tu vista guardada.' : 'Tu vista guardada.'}</span>
      ) : null}
      {differs && !done ? (
        <div data-testid="view-changes" className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <span role="status">
            {linked && canSave
              ? 'Desde un enlace se guardan las columnas y el orden, no los filtros.'
              : saved
                ? 'Lo que ves es distinto de tu vista guardada.'
                : 'Podés guardar estas columnas, filtros y orden como tu vista.'}
          </span>
          {canSave ? (
            <button type="button" className={SECTION_BUTTON} disabled={status === 'saving'} onClick={onSave}>
              {status === 'saving' ? 'Guardando…' : saved ? 'Guardar cambios' : 'Guardar vista'}
            </button>
          ) : null}
          {saved ? (
            <button type="button" className={SECTION_BUTTON} onClick={onReset}>
              Volver a la vista
            </button>
          ) : null}
        </div>
      ) : null}
      {remove}
      {errorMessage ? (
        <span role="alert" className="text-status-danger">
          {errorMessage}
        </span>
      ) : null}
    </div>
  );
}
