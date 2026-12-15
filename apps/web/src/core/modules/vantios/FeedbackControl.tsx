'use client';

import React, { useId, useLayoutEffect, useRef, useState } from 'react';
import { ThumbsDown, ThumbsUp } from 'lucide-react';
import type { ChatFeedback, FeedbackReasonKey } from './chatTypes';

/** The chips of «¿Qué estuvo mal?»: a fixed set, the same the server accepts (S28). */
export const FEEDBACK_REASONS: ReadonlyArray<{ id: FeedbackReasonKey; label: string }> = [
  { id: 'not_understood', label: 'No entendió la pregunta' },
  { id: 'wrong_data', label: 'Datos incorrectos' },
  { id: 'too_slow', label: 'Muy lento' },
  { id: 'other', label: 'Otro' },
];

export const FEEDBACK_COMMENT_MAX = 500;

export interface FeedbackControlProps {
  value: ChatFeedback | null;
  /** Saves the mark (`null` withdraws it). Resolves `false` when it could not be saved. */
  onChange: (next: ChatFeedback | null) => Promise<boolean>;
}

/**
 * 👍/👎 under a VantiOS answer (S28). A thumb is recorded as soon as it is pressed; pressing 👎 also
 * opens «¿Qué estuvo mal?» where a reason chip and a comment of up to 500 characters can be added.
 * Pressing the active thumb again withdraws the mark.
 */
export function FeedbackControl({ value, onChange }: FeedbackControlProps) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState<FeedbackReasonKey | null>(null);
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const popoverId = useId();
  const downRef = useRef<HTMLButtonElement>(null);
  const firstChipRef = useRef<HTMLButtonElement>(null);

  /** Set when the popover closes: the focus goes back to 👎 once the buttons are enabled again. */
  const restoreFocus = useRef(false);

  // Layout effects: the focus moves in the same commit that shows or hides the popover, so there is
  // no moment where the popover is gone (or open) and the focus has not caught up yet.
  useLayoutEffect(() => {
    if (open) firstChipRef.current?.focus();
  }, [open]);

  useLayoutEffect(() => {
    if (restoreFocus.current && !open && !busy) {
      restoreFocus.current = false;
      downRef.current?.focus();
    }
  });

  const save = async (next: ChatFeedback | null): Promise<boolean> => {
    setBusy(true);
    setFailed(false);
    const ok = await onChange(next);
    setBusy(false);
    if (!ok) setFailed(true);
    return ok;
  };

  const close = () => {
    restoreFocus.current = true;
    setOpen(false);
  };

  const pressUp = async () => {
    setOpen(false);
    await save(value?.rating === 'up' ? null : { rating: 'up', reason: null, comment: null });
  };

  const pressDown = async () => {
    if (value?.rating === 'down') {
      setOpen(false);
      await save(null);
      return;
    }
    setReason(null);
    setComment('');
    if (await save({ rating: 'down', reason: null, comment: null })) setOpen(true);
  };

  const submit = async () => {
    const text = comment.trim();
    const ok = await save({ rating: 'down', reason, comment: text ? text : null });
    if (ok) close();
  };

  return (
    <div className="vantios-fb">
      <button
        type="button"
        className="vantios-ib vantios-ib-sm"
        aria-label="Respuesta útil"
        aria-pressed={value?.rating === 'up'}
        disabled={busy}
        onClick={() => void pressUp()}
      >
        <ThumbsUp size={14} aria-hidden="true" />
      </button>
      <button
        ref={downRef}
        type="button"
        className="vantios-ib vantios-ib-sm"
        aria-label="Respuesta no útil"
        aria-pressed={value?.rating === 'down'}
        aria-expanded={open}
        aria-controls={open ? popoverId : undefined}
        disabled={busy}
        onClick={() => void pressDown()}
      >
        <ThumbsDown size={14} aria-hidden="true" />
      </button>
      {failed ? (
        <span className="vantios-fb-err" role="alert">
          No se pudo guardar tu valoración.
        </span>
      ) : null}
      {open ? (
        <div
          id={popoverId}
          role="group"
          aria-label="¿Qué estuvo mal?"
          className="vantios-fb-pop"
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.stopPropagation();
              close();
            }
          }}
        >
          <p className="vantios-fb-title">¿Qué estuvo mal?</p>
          <div className="vantios-fb-chips">
            {FEEDBACK_REASONS.map((chip, i) => (
              <button
                key={chip.id}
                ref={i === 0 ? firstChipRef : undefined}
                type="button"
                className="vantios-fb-chip"
                aria-pressed={reason === chip.id}
                onClick={() => setReason(reason === chip.id ? null : chip.id)}
              >
                {chip.label}
              </button>
            ))}
          </div>
          <label className="vantios-fb-label" htmlFor={`${popoverId}-c`}>
            Comentario (opcional)
          </label>
          <textarea
            id={`${popoverId}-c`}
            className="vantios-fb-text"
            rows={2}
            maxLength={FEEDBACK_COMMENT_MAX}
            value={comment}
            onChange={(event) => setComment(event.target.value)}
          />
          <p className="vantios-fb-count" aria-hidden="true">
            {comment.length}/{FEEDBACK_COMMENT_MAX}
          </p>
          <div className="vantios-fb-row">
            <button type="button" className="vantios-btn" onClick={close} disabled={busy}>
              Ahora no
            </button>
            <button
              type="button"
              className="vantios-btn vantios-btn-primary"
              onClick={() => void submit()}
              disabled={busy}
            >
              Enviar
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
