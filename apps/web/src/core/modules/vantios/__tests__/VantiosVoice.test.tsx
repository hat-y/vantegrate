// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { VantiosThreadDetailDto } from '@vantegrate/api-types';
import { resetNavigationStore, seedNavigationForTests } from '@/core/navigation/navigationStore';
import { createNavApp } from '@/core/navigation/createNavApp';

vi.mock('next/navigation', () => ({ usePathname: () => '/arconte/mesa', useRouter: () => ({ refresh: vi.fn() }) }));

import { VantiosChat } from '../VantiosChat';
import { formatClock } from '../voice';
import { messagesFromThread } from '../useVantiosChat';

const enc = new TextEncoder();

interface Call {
  url: string;
  method: string;
  body: unknown;
  form?: FormData;
}

let calls: Call[];
/** What `GET /api/ai/voice/config` answers; `null` is a 403/404. */
let config: { enabled: boolean; maxSeconds: number; accept: string[] } | null;
/** How the next transcriptions end, in order. */
let transcripts: Array<{ status: number; body: unknown }>;

function installFetch() {
  calls = [];
  transcripts = [];
  config = { enabled: true, maxSeconds: 90, accept: ['audio/webm', 'audio/mp4'] };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = String(input);
      const method = init.method ?? 'GET';
      calls.push({
        url,
        method,
        body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined,
        form: init.body instanceof FormData ? init.body : undefined,
      });
      if (url === '/api/ai/voice/config') {
        return config
          ? new Response(JSON.stringify(config), { status: 200 })
          : new Response('{}', { status: 404 });
      }
      if (url === '/api/ai/threads' && method === 'POST') {
        return new Response(JSON.stringify({ id: 't1' }), { status: 201 });
      }
      if (url === '/api/ai/threads/t1/voice' && method === 'POST') {
        const next = transcripts.shift() ?? {
          status: 200,
          body: { text: 'cuántos pedidos hay hoy', seconds: 1, truncated: false },
        };
        return new Response(JSON.stringify(next.body), { status: next.status });
      }
      if (url === '/api/ai/threads/t1/runs') {
        return new Response(
          new ReadableStream<Uint8Array>({
            start(c) {
              c.enqueue(
                enc.encode(
                  'id: 1\nevent: RUN_FINISHED\ndata: {"message_id":"m","model":"x","latency_ms":1}\n\n',
                ),
              );
              c.close();
            },
          }),
          { status: 200, headers: { 'content-type': 'text/event-stream', 'x-run-id': 'r1' } },
        );
      }
      return new Response('{}', { status: 404 });
    }),
  );
}

// ── The browser boundary: MediaRecorder and getUserMedia ──────────────────────────────────────

class FakeRecorder {
  static instances: FakeRecorder[] = [];
  static supported: string[] = ['audio/webm;codecs=opus'];
  static isTypeSupported = (type: string) => FakeRecorder.supported.includes(type);
  state: 'inactive' | 'recording' = 'inactive';
  mimeType: string;
  ondataavailable: ((e: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  constructor(
    readonly stream: unknown,
    options?: { mimeType?: string },
  ) {
    this.mimeType = options?.mimeType ?? '';
    FakeRecorder.instances.push(this);
  }
  start() {
    this.state = 'recording';
  }
  stop() {
    this.state = 'inactive';
    this.ondataavailable?.({ data: new Blob(['audio-bytes'], { type: this.mimeType }) });
    this.onstop?.();
  }
}

let trackStops: number;
let getUserMedia: ReturnType<typeof vi.fn>;

function installRecorder() {
  FakeRecorder.instances = [];
  FakeRecorder.supported = ['audio/webm;codecs=opus'];
  trackStops = 0;
  getUserMedia = vi.fn(async () => ({ getTracks: () => [{ stop: () => (trackStops += 1) }] }));
  vi.stubGlobal('MediaRecorder', FakeRecorder);
  Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia }, configurable: true });
}

const textarea = () => screen.getByLabelText('Mensaje para VantiOS') as HTMLTextAreaElement;
const mic = () => screen.queryByRole('button', { name: 'Grabar nota de voz' });
const send = () => screen.getByRole('button', { name: 'Enviar' }) as HTMLButtonElement;
const voiceCalls = () => calls.filter((c) => c.url.endsWith('/voice') && c.method === 'POST');
const runCalls = () => calls.filter((c) => c.url.endsWith('/runs'));

async function openPanel() {
  fireEvent.click(screen.getByRole('button', { name: 'Abrir VantiOS' }));
  await screen.findByRole('complementary', { name: 'VantiOS' });
}

async function ready() {
  render(<VantiosChat username="Lucía" />);
  await openPanel();
  await waitFor(() => expect(mic()).not.toBeNull());
}

async function record() {
  await act(async () => {
    fireEvent.click(mic()!);
  });
  await screen.findByRole('group', { name: 'Grabando nota de voz' });
}

beforeEach(() => {
  installFetch();
  installRecorder();
  window.localStorage.clear();
  window.sessionStorage.clear();
  seedNavigationForTests([
    createNavApp({
      id: 'arconte',
      label: 'Arconte',
      icon: 'arconte',
      tabs: [{ id: 'mesa', label: 'Mesa de entrada', slug: 'mesa', componentKey: 'ArconteMesaPage' }],
    }),
  ]);
});

afterEach(() => {
  cleanup();
  resetNavigationStore();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, 'mediaDevices');
});

describe('the microphone button', () => {
  it('shows only when the backend says voice is enabled for this person', async () => {
    await ready();
    expect(mic()?.getAttribute('title')).toBe('Grabar nota de voz');
  });

  it.each([
    ['the setting is off or the grant is missing (enabled: false)', { enabled: false, maxSeconds: 90, accept: [] }],
    ['the config cannot be read (403 / 404)', null],
  ])('stays hidden when %s', async (_name, answer) => {
    config = answer;
    render(<VantiosChat username="Lucía" />);
    await openPanel();
    await waitFor(() => expect(calls.some((c) => c.url === '/api/ai/voice/config')).toBe(true));
    expect(mic()).toBeNull();
    expect(screen.queryByRole('group', { name: 'Grabando nota de voz' })).toBeNull();
    expect(getUserMedia).not.toHaveBeenCalled();
  });

  it('is also on the phone sheet, with a name for screen readers', async () => {
    vi.stubGlobal(
      'matchMedia',
      (query: string) =>
        ({
          matches: query.includes('max-width: 639px'),
          media: query,
          addEventListener: () => {},
          removeEventListener: () => {},
        }) as unknown as MediaQueryList,
    );
    render(<VantiosChat username="Lucía" />);
    fireEvent.click(screen.getByRole('button', { name: 'Abrir VantiOS' }));
    await waitFor(() => expect(mic()).not.toBeNull());
    expect(mic()!.getAttribute('aria-label')).toBe('Grabar nota de voz');
  });
});

describe('recording', () => {
  it('asks for the microphone, picks a supported type, shows a running timer and stops into a note', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    await ready();
    await record();
    expect(getUserMedia).toHaveBeenCalledWith({ audio: true });
    expect(FakeRecorder.instances[0].mimeType).toBe('audio/webm;codecs=opus');
    const timer = screen.getByRole('timer');
    expect(timer.textContent).toContain('0:00');
    expect(timer.textContent).toContain('1:30');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(screen.getByRole('timer').textContent).toContain('0:05');
    // While recording, the message cannot be sent and the recording can be cancelled.
    expect(send().disabled).toBe(true);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Detener grabación' }));
    });
    const note = await screen.findByRole('group', { name: 'Nota de voz' });
    expect(within(note).getByText('Nota de voz · 0:05')).toBeTruthy();
    expect(trackStops).toBe(1);
    expect(send().disabled).toBe(false);
    // Nothing is uploaded until the message is sent.
    expect(voiceCalls()).toHaveLength(0);
  });

  it('stops by itself at the maximum the backend allows and says so', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    config = { enabled: true, maxSeconds: 3, accept: [] };
    await ready();
    await record();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3500);
    });
    expect(FakeRecorder.instances[0].state).toBe('inactive');
    const note = await screen.findByRole('group', { name: 'Nota de voz' });
    expect(within(note).getByText('Nota de voz · 0:03')).toBeTruthy();
    expect(screen.getByRole('status').textContent).toContain('máximo de 3 segundos');
    expect(trackStops).toBe(1);
  });

  it('cancelling discards the audio, releases the microphone and uploads nothing', async () => {
    await ready();
    await record();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Cancelar grabación' }));
    });
    expect(screen.queryByRole('group', { name: 'Grabando nota de voz' })).toBeNull();
    expect(screen.queryByRole('group', { name: 'Nota de voz' })).toBeNull();
    expect(trackStops).toBe(1);
    expect(voiceCalls()).toHaveLength(0);
    expect(send().disabled).toBe(true);
    // The button is available again.
    expect(mic()).not.toBeNull();
  });

  it('a recorded note can be removed before sending', async () => {
    await ready();
    await record();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Detener grabación' }));
    });
    await screen.findByRole('group', { name: 'Nota de voz' });
    fireEvent.click(screen.getByRole('button', { name: 'Quitar nota de voz' }));
    expect(screen.queryByRole('group', { name: 'Nota de voz' })).toBeNull();
    expect(send().disabled).toBe(true);
  });

  it('tells the person, in Spanish, when the browser denies the microphone', async () => {
    getUserMedia.mockRejectedValueOnce(new DOMException('denied', 'NotAllowedError'));
    await ready();
    await act(async () => {
      fireEvent.click(mic()!);
    });
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('permiso para usar el micrófono');
    expect(FakeRecorder.instances).toHaveLength(0);
    expect(screen.queryByRole('group', { name: 'Grabando nota de voz' })).toBeNull();
  });

  it('tells the person when there is no microphone or no MediaRecorder', async () => {
    getUserMedia.mockRejectedValueOnce(new DOMException('none', 'NotFoundError'));
    await ready();
    await act(async () => {
      fireEvent.click(mic()!);
    });
    expect((await screen.findByRole('alert')).textContent).toContain('No se encontró un micrófono');
    cleanup();

    Reflect.deleteProperty(globalThis, 'MediaRecorder');
    vi.stubGlobal('MediaRecorder', undefined);
    render(<VantiosChat username="Lucía" />);
    await openPanel();
    await waitFor(() => expect(mic()).not.toBeNull());
    await act(async () => {
      fireEvent.click(mic()!);
    });
    expect((await screen.findByRole('alert')).textContent).toContain('no permite grabar audio');
    expect(getUserMedia).toHaveBeenCalledTimes(1);
  });
});

describe('sending a voice note', () => {
  async function recordNote() {
    await ready();
    await record();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Detener grabación' }));
    });
    await screen.findByRole('group', { name: 'Nota de voz' });
  }

  it('transcribes it first, sends the transcript as the text and shows the label with the transcript', async () => {
    await recordNote();
    fireEvent.click(send());
    await waitFor(() => expect(runCalls()).toHaveLength(1));
    const [up] = voiceCalls();
    expect(up.url).toBe('/api/ai/threads/t1/voice');
    const audio = up.form?.get('audio') as File;
    expect(audio.type).toBe('audio/webm;codecs=opus');
    expect(audio.size).toBe('audio-bytes'.length);
    expect(up.form?.get('seconds')).toBe('1');
    // The model gets text only: the run carries the transcript and the mark, never the audio.
    expect(runCalls()[0].body).toMatchObject({ text: 'cuántos pedidos hay hoy', voiceSeconds: 1 });
    expect(calls.indexOf(up)).toBeLessThan(calls.indexOf(runCalls()[0]));
    const sent = await screen.findByTestId('vantios-message-user');
    expect(within(sent).getByText('Nota de voz · 0:01')).toBeTruthy();
    expect(within(sent).getByText(/cuántos pedidos hay hoy/)).toBeTruthy();
    // The composer is clean again.
    expect(screen.queryByRole('group', { name: 'Nota de voz' })).toBeNull();
  });

  it('puts what the person typed before the transcript', async () => {
    await recordNote();
    fireEvent.change(textarea(), { target: { value: 'Mirá esto:' } });
    fireEvent.click(send());
    await waitFor(() => expect(runCalls()).toHaveLength(1));
    expect(runCalls()[0].body).toMatchObject({ text: 'Mirá esto:\n\ncuántos pedidos hay hoy' });
  });

  it('shows the server reason when the transcription fails and keeps the note to try again, transcribing once', async () => {
    transcripts.push({
      status: 502,
      body: { detail: 'No se pudo transcribir la nota de voz. Probá de nuevo.' },
    });
    await recordNote();
    fireEvent.click(send());
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('No se pudo transcribir la nota de voz');
    expect(runCalls()).toHaveLength(0);
    expect(screen.getByRole('group', { name: 'Nota de voz' })).toBeTruthy();
    // Retry: the same note goes out, no new recording.
    fireEvent.click(send());
    await waitFor(() => expect(runCalls()).toHaveLength(1));
    expect(voiceCalls()).toHaveLength(2);
    expect(FakeRecorder.instances).toHaveLength(1);
  });

  it('formats the clock as minutes and seconds', () => {
    expect(formatClock(0)).toBe('0:00');
    expect(formatClock(12)).toBe('0:12');
    expect(formatClock(90)).toBe('1:30');
    expect(formatClock(600)).toBe('10:00');
  });

  it('shows the voice-note label with the transcript when a stored conversation is opened', () => {
    const detail = {
      id: 't1',
      createdAt: '',
      updatedAt: '',
      messages: [
        { id: 'm1', role: 'user', content: 'cuántos pedidos hay', toolTrace: [], createdAt: '', voiceSeconds: 12 },
        { id: 'm2', role: 'user', content: 'escrito', toolTrace: [], createdAt: '' },
      ],
    } as unknown as VantiosThreadDetailDto;
    const [voice, typed] = messagesFromThread(detail);
    expect(voice.voiceSeconds).toBe(12);
    expect(typed.voiceSeconds).toBeUndefined();
  });
});
