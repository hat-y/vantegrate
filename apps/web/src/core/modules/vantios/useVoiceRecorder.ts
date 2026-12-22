'use client';

import { userMessage } from '@/core/lib/errors/userError';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { VantiosVoiceConfigDto } from '@vantegrate/api-types';
import {
  NO_RECORDER_MESSAGE,
  canRecord,
  microphoneError,
  pickRecordingType,
  transcribeVoice,
} from './voice';

/** A finished recording waiting to be sent. The transcript is kept once obtained (never asked twice). */
export interface VoiceNote {
  blob: Blob;
  seconds: number;
  transcript?: string;
}

export type RecorderStatus = 'idle' | 'starting' | 'recording' | 'recorded';

/**
 * Records one voice note with MediaRecorder: start, a visible timer, stop or cancel, and a hard
 * stop at `config.maxSeconds`. The note stays in memory until the message is sent
 * (`transcribe`), removed (`discard`) or the composer goes away; nothing is uploaded before the
 * person sends it.
 */
export function useVoiceRecorder(config: VantiosVoiceConfigDto | null) {
  const [status, setStatus] = useState<RecorderStatus>('idle');
  const [elapsed, setElapsed] = useState(0);
  const [note, setNote] = useState<VoiceNote | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** A neutral message ("llegaste al máximo"), not an error. */
  const [notice, setNotice] = useState<string | null>(null);
  const [transcribing, setTranscribing] = useState(false);

  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const startedAt = useRef(0);
  const cancelled = useRef(false);
  const limitHit = useRef(false);
  const maxSeconds = config?.maxSeconds ?? 0;
  const maxRef = useRef(maxSeconds);
  useEffect(() => {
    maxRef.current = maxSeconds;
  });

  const release = useCallback(() => {
    if (timerRef.current) clearInterval(timerRef.current);
    timerRef.current = null;
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
  }, []);

  const stop = useCallback(() => {
    const recorder = recorderRef.current;
    if (recorder && recorder.state !== 'inactive') recorder.stop();
  }, []);

  const start = useCallback(async () => {
    if (status !== 'idle' || !config?.enabled) return;
    setError(null);
    setNotice(null);
    if (!canRecord()) {
      setError(NO_RECORDER_MESSAGE);
      return;
    }
    setStatus('starting');
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (err) {
      setError(microphoneError(err));
      setStatus('idle');
      return;
    }
    const type = pickRecordingType();
    let recorder: MediaRecorder;
    try {
      recorder = type ? new MediaRecorder(stream, { mimeType: type }) : new MediaRecorder(stream);
    } catch {
      stream.getTracks().forEach((t) => t.stop());
      setError(NO_RECORDER_MESSAGE);
      setStatus('idle');
      return;
    }
    streamRef.current = stream;
    recorderRef.current = recorder;
    chunksRef.current = [];
    cancelled.current = false;
    limitHit.current = false;
    recorder.ondataavailable = (event: BlobEvent) => {
      if (event.data && event.data.size > 0) chunksRef.current.push(event.data);
    };
    recorder.onstop = () => {
      const seconds = Math.min(
        Math.max(1, Math.round((Date.now() - startedAt.current) / 1000)),
        maxRef.current || 600,
      );
      const chunks = chunksRef.current;
      chunksRef.current = [];
      recorderRef.current = null;
      release();
      if (cancelled.current || chunks.length === 0) {
        setStatus('idle');
        setElapsed(0);
        return;
      }
      const blob = new Blob(chunks, { type: recorder.mimeType || type || chunks[0].type });
      setNote({ blob, seconds });
      setElapsed(seconds);
      setStatus('recorded');
      if (limitHit.current) {
        setNotice(
          `Llegaste al máximo de ${maxRef.current} ${maxRef.current === 1 ? 'segundo' : 'segundos'}. La nota quedó lista para enviar.`,
        );
      }
    };
    startedAt.current = Date.now();
    setElapsed(0);
    setStatus('recording');
    recorder.start();
    timerRef.current = setInterval(() => {
      const seconds = Math.floor((Date.now() - startedAt.current) / 1000);
      setElapsed(seconds);
      if (maxRef.current > 0 && seconds >= maxRef.current) {
        limitHit.current = true;
        if (timerRef.current) clearInterval(timerRef.current);
        timerRef.current = null;
        stop();
      }
    }, 250);
  }, [config, release, status, stop]);

  const cancel = useCallback(() => {
    cancelled.current = true;
    const recorder = recorderRef.current;
    if (recorder && recorder.state !== 'inactive') recorder.stop();
    else {
      release();
      setStatus('idle');
    }
    setElapsed(0);
    setNotice(null);
  }, [release]);

  const discard = useCallback(() => {
    setNote(null);
    setStatus('idle');
    setElapsed(0);
    setError(null);
    setNotice(null);
  }, []);

  /**
   * The transcript of the note (asked of the server once; kept for a retry). Resolves `null`
   * after setting `error` when it fails: the note stays so the person can try again.
   */
  const transcribe = useCallback(
    async (threadId: string): Promise<string | null> => {
      if (!note) return null;
      if (note.transcript) return note.transcript;
      setError(null);
      setTranscribing(true);
      try {
        const result = await transcribeVoice(threadId, note.blob, note.seconds);
        setNote((prev) => (prev ? { ...prev, transcript: result.text } : prev));
        if (result.truncated) {
          setNotice('La transcripción era muy larga y se recortó al máximo de un mensaje.');
        }
        return result.text;
      } catch (err) {
        setError(
          userMessage(err, 'No se pudo transcribir la nota de voz. Probá de nuevo.'),
        );
        return null;
      } finally {
        setTranscribing(false);
      }
    },
    [note],
  );

  // Leaving the composer while recording discards the audio and frees the microphone.
  useEffect(
    () => () => {
      cancelled.current = true;
      const recorder = recorderRef.current;
      if (recorder && recorder.state !== 'inactive') recorder.stop();
      release();
    },
    [release],
  );

  return { status, elapsed, note, error, notice, transcribing, start, stop, cancel, discard, transcribe };
}
