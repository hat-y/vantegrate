'use client';

import React, { memo, useEffect, useState } from 'react';
import { ArrowUp, Globe, Square, X } from 'lucide-react';
import type { ViewContext } from './chatTypes';
import { ViewIcon, viewLabel } from './parts';

export interface ComposerProps {
  /** The view the question is about; `null` = the chip was removed (or there is no view). */
  chip: ViewContext | null;
  busy: boolean;
  enterSends: boolean;
  textareaRef: React.RefObject<HTMLTextAreaElement | null>;
  onRemoveChip: () => void;
  onSend: (text: string) => void;
  onStop: () => void;
}

const MAX_HEIGHT = 140;

/**
 * The composer owns the draft, so typing never re-renders the message list. Enter sends and
 * Shift+Enter inserts a newline (unless the preference is flipped); an IME composition never
 * sends.
 */
export const Composer = memo(function Composer({
  chip,
  busy,
  enterSends,
  textareaRef,
  onRemoveChip,
  onSend,
  onStop,
}: ComposerProps) {
  const [draft, setDraft] = useState('');

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, MAX_HEIGHT)}px`;
  }, [draft, textareaRef]);

  const canSend = draft.trim().length > 0 && !busy;

  function submit() {
    if (!canSend) return;
    onSend(draft);
    setDraft('');
  }

  const placeholder = chip
    ? `Preguntá sobre ${chip.tabLabel}…`
    : 'Preguntá sobre cualquier app de VantegrateOS…';

  return (
    <form
      className="vantios-comp"
      autoComplete="off"
      onSubmit={(event) => {
        event.preventDefault();
        if (busy) onStop();
        else submit();
      }}
    >
      <div className="vantios-box">
        <div className="vantios-chips">
          {chip ? (
            <span className="vantios-cchip">
              <ViewIcon view={chip} />
              {viewLabel(chip)}
              <button
                type="button"
                aria-label={`Quitar el contexto de ${viewLabel(chip)}`}
                onClick={onRemoveChip}
              >
                <X size={12} aria-hidden="true" />
              </button>
            </span>
          ) : (
            <span className="vantios-cchip vantios-cchip-glob">
              <Globe size={12} aria-hidden="true" />
              Todo VantegrateOS
            </span>
          )}
        </div>
        <textarea
          ref={textareaRef}
          value={draft}
          rows={1}
          placeholder={placeholder}
          aria-label="Mensaje para VantiOS"
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== 'Enter') return;
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            const wants = enterSends ? !event.shiftKey : event.metaKey || event.ctrlKey;
            if (!wants) return;
            event.preventDefault();
            submit();
          }}
        />
        <div className="vantios-tools">
          {busy ? (
            <button
              type="button"
              className="vantios-send vantios-send-stop"
              aria-label="Detener respuesta"
              onClick={onStop}
            >
              <Square size={14} fill="currentColor" aria-hidden="true" />
            </button>
          ) : (
            <button type="submit" className="vantios-send" aria-label="Enviar" disabled={!canSend}>
              <ArrowUp size={16} aria-hidden="true" />
            </button>
          )}
        </div>
      </div>
      <p className="vantios-foot">
        <span>VantiOS puede equivocarse. Revisá antes de aprobar.</span>
        <span>{enterSends ? 'Enter envía' : '⌘/Ctrl + Enter envía'}</span>
      </p>
    </form>
  );
});
