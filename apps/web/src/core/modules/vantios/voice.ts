import { SafeError, errorText, parseProblem } from '@/core/lib/errors/userError';
import type { VantiosVoiceConfigDto, VantiosVoiceTranscriptDto } from '@vantegrate/api-types';

/** `0:05`, `1:30`, `10:00`. */
export function formatClock(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** Types tried in order: WebM/Opus (Chrome, Edge, Firefox), MP4/AAC (Safari), Ogg/Opus. */
const RECORDING_TYPES = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'];

/** The first type this browser's MediaRecorder can produce; `''` lets the browser choose. */
export function pickRecordingType(): string {
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') return '';
  return RECORDING_TYPES.find((t) => MediaRecorder.isTypeSupported(t)) ?? '';
}

/** Whether this browser can record at all (MediaRecorder and a microphone API). */
export function canRecord(): boolean {
  return (
    typeof MediaRecorder !== 'undefined' &&
    typeof navigator !== 'undefined' &&
    typeof navigator.mediaDevices?.getUserMedia === 'function'
  );
}

export const NO_RECORDER_MESSAGE =
  'Tu navegador no permite grabar audio. Probá con una versión reciente de Chrome, Edge, Firefox o Safari.';

/** The Spanish sentence for a failed `getUserMedia`. */
export function microphoneError(err: unknown): string {
  const name = err instanceof DOMException ? err.name : '';
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return 'No tenés permiso para usar el micrófono. Habilitalo en el navegador y volvé a intentar.';
  }
  if (name === 'NotFoundError' || name === 'OverconstrainedError') {
    return 'No se encontró un micrófono. Conectá uno y volvé a intentar.';
  }
  if (name === 'NotReadableError') {
    return 'No se pudo usar el micrófono: otra aplicación lo está usando.';
  }
  return 'No se pudo iniciar la grabación. Probá de nuevo.';
}

/** `GET /api/ai/voice/config`; `null` when it cannot be read (the microphone stays hidden). */
export async function fetchVoiceConfig(): Promise<VantiosVoiceConfigDto | null> {
  try {
    const res = await fetch('/api/ai/voice/config');
    if (!res.ok) return null;
    return (await res.json()) as VantiosVoiceConfigDto;
  } catch {
    return null;
  }
}

export class VoiceError extends SafeError {}

/**
 * Sends the recording to be transcribed (the audio is not kept by the server) and returns the
 * transcript. Throws a `VoiceError` with a message in Spanish.
 */
export async function transcribeVoice(
  threadId: string,
  audio: Blob,
  seconds: number,
  signal?: AbortSignal,
): Promise<VantiosVoiceTranscriptDto> {
  const form = new FormData();
  form.append('audio', audio, 'nota-de-voz');
  form.append('seconds', String(seconds));
  let res: Response;
  try {
    res = await fetch(`/api/ai/threads/${encodeURIComponent(threadId)}/voice`, {
      method: 'POST',
      body: form,
      signal,
    });
  } catch {
    throw new VoiceError('No se pudo enviar la nota de voz. Revisá tu conexión y probá de nuevo.');
  }
  if (!res.ok) {
    const body = parseProblem(await res.text().catch(() => ''));
    throw new VoiceError(
      errorText({
        status: res.status,
        code: body?.code,
        detail: body?.detail,
        fallback: 'No se pudo transcribir la nota de voz. Probá de nuevo.',
      }),
    );
  }
  return (await res.json()) as VantiosVoiceTranscriptDto;
}
