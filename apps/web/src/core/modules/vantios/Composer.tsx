'use client';

import React, { memo, useEffect, useRef, useState } from 'react';
import { ArrowUp, FileText, Globe, Image as ImageIcon, Mic, Paperclip, Square, X } from 'lucide-react';
import type { VantiosAttachmentConfigDto, VantiosVoiceConfigDto } from '@vantegrate/api-types';
import { useKeyboard, withMod } from '@/core/lib/shortcuts';
import { extensionOf, formatSize } from './attachments';
import type { ChatAttachment, ChatVoice, ViewContext } from './chatTypes';
import { ViewIcon, viewLabel } from './parts';
import { useAttachments } from './useAttachments';
import { useVoiceRecorder } from './useVoiceRecorder';
import { formatClock } from './voice';

export interface ComposerProps {
  /** The view the question is about; `null` = the chip was removed (or there is no view). */
  chip: ViewContext | null;
  busy: boolean;
  enterSends: boolean;
  textareaRef: React.RefObject<HTMLTextAreaElement | null>;
  onRemoveChip: () => void;
  onSend: (text: string, files?: ChatAttachment[], voice?: ChatVoice) => void;
  onStop: () => void;
  /**
   * What the backend allows for files (`GET /api/ai/attachments/config`). The paperclip shows only
   * when `enabled` (the tenant setting AND the person's grant): without it nothing about files
   * is rendered.
   */
  attachments?: VantiosAttachmentConfigDto | null;
  /**
   * What the backend allows for voice notes (`GET /api/ai/voice/config`). The microphone shows only
   * when `enabled` (the tenant setting AND the person's grant AND a transcription provider).
   */
  voice?: VantiosVoiceConfigDto | null;
  /** The open conversation, and how to open one when files are added before the first message. */
  threadId?: string | null;
  ensureThread?: () => Promise<string>;
}

const IMAGE_EXTENSIONS = ['png', 'jpg', 'jpeg', 'webp'];

const noThread = () => Promise.reject(new Error('no conversation'));

const MAX_HEIGHT = 140;
/** The longest message a run takes (the backend's limit). */
const MAX_TEXT = 8_000;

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
  voice = null,
  threadId = null,
  ensureThread = noThread,
}: ComposerProps) {
  const [draft, setDraft] = useState('');
  const sendKeys = withMod(useKeyboard(), 'Enter');
  const sendHint = enterSends ? 'Enter envía' : sendKeys && `${sendKeys} envía`;
  const picker = useRef<HTMLInputElement>(null);
  const files = useAttachments(attachments, threadId, ensureThread);
  const canAttach = attachments?.enabled === true;
  const canRecord = voice?.enabled === true;
  const recorder = useVoiceRecorder(voice);
  const recording = recorder.status === 'recording' || recorder.status === 'starting';
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, MAX_HEIGHT)}px`;
  }, [draft, textareaRef]);

  const hasNote = canRecord && recorder.note !== null;
  const canSend =
    (draft.trim().length > 0 || hasNote || files.files.some((f) => f.status === 'ready')) &&
    !recording &&
    !recorder.transcribing &&
    !busy &&
    !files.uploading;

  async function submit() {
    if (!canSend) return;
    setProblem(null);
    if (!hasNote || !recorder.note) {
      onSend(draft, files.take());
      setDraft('');
      return;
    }
    // A voice note is transcribed once, here, and the transcript is the text of the message.
    let transcript: string | null;
    try {
      transcript = await recorder.transcribe(await ensureThread());
    } catch {
      setProblem('No se pudo abrir el chat para enviar la nota de voz. Probá de nuevo.');
      return;
    }
    if (transcript === null) return;
    const text = [draft.trim(), transcript].filter(Boolean).join('\n\n');
    if (text.length > MAX_TEXT) {
      setProblem('El mensaje es demasiado largo. Borrá parte del texto y volvé a enviarlo.');
      return;
    }
    const seconds = recorder.note.seconds;
    onSend(text, files.take(), { seconds });
    setDraft('');
    recorder.discard();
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
        else void submit();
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
            void submit();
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
        {canRecord && recording ? (
          <div className="vantios-rec" role="group" aria-label="Grabando nota de voz">
            <span className="vantios-rec-dot" aria-hidden="true" />
            <span className="vantios-rec-time" role="timer" aria-live="off">
              {formatClock(recorder.elapsed)} / {formatClock(voice?.maxSeconds ?? 0)}
            </span>
            <button
              type="button"
              className="vantios-rec-btn"
              aria-label="Detener grabación"
              disabled={recorder.status !== 'recording'}
              onClick={recorder.stop}
            >
              <Square size={14} fill="currentColor" aria-hidden="true" />
              <span>Detener</span>
            </button>
            <button
              type="button"
              className="vantios-rec-btn"
              aria-label="Cancelar grabación"
              onClick={recorder.cancel}
            >
              <X size={14} aria-hidden="true" />
              <span>Cancelar</span>
            </button>
          </div>
        ) : null}
        {hasNote && recorder.note ? (
          <div className="vantios-voice-note" role="group" aria-label="Nota de voz">
            <Mic size={14} aria-hidden="true" />
            <span className="vantios-file-name">Nota de voz · {formatClock(recorder.note.seconds)}</span>
            {recorder.transcribing ? (
              <span className="vantios-file-note" role="status">
                Transcribiendo…
              </span>
            ) : null}
            <button
              type="button"
              aria-label="Quitar nota de voz"
              disabled={recorder.transcribing}
              onClick={recorder.discard}
            >
              <X size={12} aria-hidden="true" />
            </button>
          </div>
        ) : null}
        {canRecord && (recorder.error ?? problem) ? (
          <p className="vantios-file-note vantios-file-err" role="alert">
            {recorder.error ?? problem}
          </p>
        ) : null}
        {canRecord && recorder.notice && !recorder.error ? (
          <p className="vantios-file-note" role="status">
            {recorder.notice}
          </p>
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
                  '.png,.jpg,.jpeg,.webp,.pdf,.docx,.txt,.md,.xlsx,.csv',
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
          {canRecord ? (
            <button
              type="button"
              className="vantios-attach vantios-mic"
              aria-label="Grabar nota de voz"
              title="Grabar nota de voz"
              disabled={busy || recording || hasNote || recorder.transcribing}
              onClick={() => void recorder.start()}
            >
              <Mic size={16} aria-hidden="true" />
            </button>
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
        {sendHint ? <span>{sendHint}</span> : null}
      </p>
    </form>
  );
});
