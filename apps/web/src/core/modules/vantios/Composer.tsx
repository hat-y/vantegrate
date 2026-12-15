'use client';

import React, { memo, useEffect, useRef, useState } from 'react';
import { ArrowUp, FileText, Globe, Image as ImageIcon, Paperclip, Square, X } from 'lucide-react';
import type { VantiosAttachmentConfigDto } from '@vantegrate/api-types';
import { extensionOf, formatSize } from './attachments';
import type { ChatAttachment, ViewContext } from './chatTypes';
import { ViewIcon, viewLabel } from './parts';
import { useAttachments } from './useAttachments';

export interface ComposerProps {
  /** The view the question is about; `null` = the chip was removed (or there is no view). */
  chip: ViewContext | null;
  busy: boolean;
  enterSends: boolean;
  textareaRef: React.RefObject<HTMLTextAreaElement | null>;
  onRemoveChip: () => void;
  onSend: (text: string, files?: ChatAttachment[]) => void;
  onStop: () => void;
  /**
   * What the backend allows for files (`GET /api/ai/attachments/config`). The paperclip shows only
   * when `enabled` (the tenant setting AND the person's grant): without it nothing about files
   * is rendered.
   */
  attachments?: VantiosAttachmentConfigDto | null;
  /** The open conversation, and how to open one when files are added before the first message. */
  threadId?: string | null;
  ensureThread?: () => Promise<string>;
}

const IMAGE_EXTENSIONS = ['png', 'jpg', 'jpeg', 'webp'];

const noThread = () => Promise.reject(new Error('no conversation'));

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
  attachments = null,
  threadId = null,
  ensureThread = noThread,
}: ComposerProps) {
  const [draft, setDraft] = useState('');
  const picker = useRef<HTMLInputElement>(null);
  const files = useAttachments(attachments, threadId, ensureThread);
  const canAttach = attachments?.enabled === true;

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, MAX_HEIGHT)}px`;
  }, [draft, textareaRef]);

  const canSend = draft.trim().length > 0 && !busy && !files.uploading;

  function submit() {
    if (!canSend) return;
    onSend(draft, files.take());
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
        {canAttach && files.files.length > 0 ? (
          <ul className="vantios-files" aria-label="Archivos adjuntos">
            {files.files.map((file) => (
              <li key={file.uid} className="vantios-file" data-status={file.status}>
                {IMAGE_EXTENSIONS.includes(extensionOf(file.name)) ? (
                  <ImageIcon size={14} aria-hidden="true" />
                ) : (
                  <FileText size={14} aria-hidden="true" />
                )}
                <span className="vantios-file-main">
                  <span className="vantios-file-name">{file.name}</span>
                  {file.status === 'uploading' ? (
                    <span className="vantios-file-note" role="status">
                      Subiendo…
                    </span>
                  ) : file.status === 'error' ? (
                    <span className="vantios-file-note vantios-file-err" role="alert">
                      {file.error}
                    </span>
                  ) : (
                    <span className="vantios-file-note">{formatSize(file.size)}</span>
                  )}
                </span>
                {file.status === 'uploading' ? (
                  <span className="vantios-file-bar" role="progressbar" aria-label={`Subiendo ${file.name}`} />
                ) : null}
                <button
                  type="button"
                  aria-label={`Quitar ${file.name}`}
                  onClick={() => files.remove(file.uid)}
                >
                  <X size={12} aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        <div className="vantios-tools">
          {canAttach ? (
            <>
              <input
                ref={picker}
                type="file"
                hidden
                multiple
                tabIndex={-1}
                data-testid="vantios-file-input"
                aria-label="Elegir archivos para adjuntar"
                accept={[
                  ...attachments.accept,
                  '.png,.jpg,.jpeg,.webp,.pdf,.docx,.txt,.md',
                ].join(',')}
                onChange={(event) => {
                  files.add(Array.from(event.target.files ?? []));
                  event.target.value = '';
                }}
              />
              <button
                type="button"
                className="vantios-attach"
                aria-label="Adjuntar archivos"
                title="Adjuntar archivos"
                disabled={busy}
                onClick={() => picker.current?.click()}
              >
                <Paperclip size={16} aria-hidden="true" />
              </button>
            </>
          ) : null}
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
