// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { VantiosThreadDetailDto } from '@vantegrate/api-types';
import { resetNavigationStore, seedNavigationForTests } from '@/core/navigation/navigationStore';
import { createNavApp } from '@/core/navigation/createNavApp';

vi.mock('next/navigation', () => ({ usePathname: () => '/arconte/mesa', useRouter: () => ({ refresh: vi.fn() }) }));

import { VantiosChat } from '../VantiosChat';
import { formatSize, validateFile } from '../attachments';
import { errorText } from '@/core/lib/errors/userError';
import { messagesFromThread } from '../useVantiosChat';

const enc = new TextEncoder();
const MIB = 1024 * 1024;

interface Call {
  url: string;
  method: string;
  body: unknown;
  form?: FormData;
}

let calls: Call[];
/** What `GET /api/ai/attachments/config` answers; `null` is a 403/404. */
let config: { enabled: boolean; maxMb: number; maxFiles: number; accept: string[] } | null;
/** How the next uploads end, in order: `ok` or a problem `detail`. */
let uploads: Array<{ status: number; body: unknown } | 'hold'>;
let held: Array<() => void>;
let counter: number;

function installFetch() {
  calls = [];
  uploads = [];
  held = [];
  counter = 0;
  config = { enabled: true, maxMb: 1, maxFiles: 3, accept: ['image/png', 'application/pdf'] };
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
      if (url === '/api/ai/attachments/config') {
        return config
          ? new Response(JSON.stringify(config), { status: 200 })
          : new Response('{}', { status: 404 });
      }
      if (url === '/api/ai/threads' && method === 'POST') {
        return new Response(JSON.stringify({ id: 't1' }), { status: 201 });
      }
      if (url === '/api/ai/threads/t1/attachments' && method === 'POST') {
        const next = uploads.shift() ?? 'ok-default';
        if (next === 'hold') await new Promise<void>((r) => held.push(r));
        if (typeof next === 'object') {
          return new Response(JSON.stringify(next.body), { status: next.status });
        }
        counter += 1;
        const file = (init.body as FormData).get('file') as File;
        return new Response(
          JSON.stringify({
            id: `a${counter}`,
            name: file.name,
            kind: 'image',
            contentType: file.type,
            sizeBytes: file.size,
          }),
          { status: 201 },
        );
      }
      if (/^\/api\/ai\/attachments\/a\d+$/.test(url) && method === 'DELETE') {
        return new Response(null, { status: 204 });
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

const textarea = () => screen.getByLabelText('Mensaje para VantiOS') as HTMLTextAreaElement;
const attachButton = () => screen.queryByRole('button', { name: 'Adjuntar archivos' });
const picker = () => screen.getByTestId('vantios-file-input') as HTMLInputElement;

function file(name: string, size = 10, type = 'image/png'): File {
  const f = new File(['x'], name, { type });
  Object.defineProperty(f, 'size', { value: size });
  return f;
}

function choose(...files: File[]) {
  fireEvent.change(picker(), { target: { files } });
}

async function openPanel() {
  fireEvent.click(screen.getByRole('button', { name: 'Abrir VantiOS' }));
  await screen.findByRole('complementary', { name: 'VantiOS' });
}

const uploadCalls = () => calls.filter((c) => c.url.endsWith('/attachments') && c.method === 'POST');
const runCalls = () => calls.filter((c) => c.url.endsWith('/runs'));
const chips = () => screen.getByRole('list', { name: 'Archivos adjuntos' });

beforeEach(() => {
  installFetch();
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
  vi.unstubAllGlobals();
});

describe('the attach button', () => {
  it('shows only when the backend says attachments are enabled for this person', async () => {
    render(<VantiosChat username="Lucía" />);
    await openPanel();
    await waitFor(() => expect(attachButton()).not.toBeNull());
    expect(picker().multiple).toBe(true);
    expect(picker().accept).toContain('.docx');
    expect(picker().accept).toContain('application/pdf');
    // Voice is a later task: no microphone.
    expect(screen.queryByRole('button', { name: /nota de voz|micr/i })).toBeNull();
  });

  it.each([
    ['the setting is off or the grant is missing (enabled: false)', { enabled: false, maxMb: 10, maxFiles: 5, accept: [] }],
    ['the config cannot be read (403 / 404)', null],
  ])('stays hidden when %s', async (_name, answer) => {
    config = answer;
    render(<VantiosChat username="Lucía" />);
    await openPanel();
    await waitFor(() => expect(calls.some((c) => c.url === '/api/ai/attachments/config')).toBe(true));
    expect(attachButton()).toBeNull();
    expect(screen.queryByTestId('vantios-file-input')).toBeNull();
    expect(screen.queryByRole('list', { name: 'Archivos adjuntos' })).toBeNull();
  });

  it('asks again each time the panel opens, so a change in Setup shows without reloading', async () => {
    config = { enabled: false, maxMb: 1, maxFiles: 3, accept: [] };
    render(<VantiosChat username="Lucía" />);
    await openPanel();
    await waitFor(() => expect(calls.filter((c) => c.url === '/api/ai/attachments/config')).toHaveLength(1));
    expect(attachButton()).toBeNull();
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('complementary', { name: 'VantiOS' })).toBeNull());
    config = { enabled: true, maxMb: 1, maxFiles: 3, accept: ['image/png'] };
    await openPanel();
    await waitFor(() => expect(attachButton()).not.toBeNull());
  });
});

describe('choosing files', () => {
  async function ready() {
    render(<VantiosChat username="Lucía" />);
    await openPanel();
    await waitFor(() => expect(attachButton()).not.toBeNull());
  }

  it('refuses a file over the size limit and one of a type that is not accepted, in Spanish, without uploading', async () => {
    await ready();
    choose(file('grande.pdf', 2 * MIB, 'application/pdf'), file('programa.exe', 10, 'application/x-msdownload'));
    const list = chips();
    expect(within(list).getByText('«grande.pdf» pesa 2 MB y el máximo es 1 MB.')).toBeTruthy();
    expect(within(list).getByText(/«programa.exe» no se puede adjuntar: solo se aceptan imágenes/)).toBeTruthy();
    expect(uploadCalls()).toHaveLength(0);
    // The refused chips can be dismissed.
    fireEvent.click(within(list).getByRole('button', { name: 'Quitar grande.pdf' }));
    expect(within(chips()).queryByText(/grande\.pdf/)).toBeNull();
    // Nothing was uploaded, so nothing is deleted either.
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
  });

  it('uploads a valid file to the conversation, shows its name and size, and can remove it', async () => {
    await ready();
    uploads.push('hold');
    choose(file('foto.png', 1536));
    // Uploading: a progress bar and a note, and the message cannot be sent yet.
    const item = await within(chips()).findByText('foto.png');
    expect(within(chips()).getByText('Subiendo…')).toBeTruthy();
    expect(within(chips()).getByRole('progressbar', { name: 'Subiendo foto.png' })).toBeTruthy();
    fireEvent.change(textarea(), { target: { value: 'mirá esto' } });
    expect((screen.getByRole('button', { name: 'Enviar' }) as HTMLButtonElement).disabled).toBe(true);
    await waitFor(() => expect(held).toHaveLength(1));
    held[0]();
    await waitFor(() => expect(within(chips()).getByText('1,5 KB')).toBeTruthy());
    expect(item.textContent).toBe('foto.png');
    const [up] = uploadCalls();
    expect(up.url).toBe('/api/ai/threads/t1/attachments');
    expect((up.form?.get('file') as File).name).toBe('foto.png');
    expect(calls.some((c) => c.url === '/api/ai/threads' && c.method === 'POST')).toBe(true);
    expect((screen.getByRole('button', { name: 'Enviar' }) as HTMLButtonElement).disabled).toBe(false);

    fireEvent.click(within(chips()).getByRole('button', { name: 'Quitar foto.png' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'DELETE' && c.url === '/api/ai/attachments/a1')).toBe(true));
    expect(screen.queryByRole('list', { name: 'Archivos adjuntos' })).toBeNull();
  });

  it('shows the server\'s own reason when the upload is refused', async () => {
    await ready();
    uploads.push({
      status: 415,
      body: { detail: 'El contenido del archivo no coincide con su extensión.' },
    });
    choose(file('falso.png', 10));
    expect(
      await within(chips()).findByText('El contenido del archivo no coincide con su extensión.'),
    ).toBeTruthy();
    expect(within(chips()).getByRole('alert')).toBeTruthy();
    // A failed chip never blocks sending or travels with the message.
    fireEvent.change(textarea(), { target: { value: 'sin el archivo' } });
    fireEvent.keyDown(textarea(), { key: 'Enter' });
    await waitFor(() => expect(runCalls()).toHaveLength(1));
    expect(runCalls()[0].body).toEqual({ text: 'sin el archivo', context: { app: 'arconte', tab: 'mesa', componentKey: 'ArconteMesaPage' } });
  });

  it('allows no more files than the backend says per message', async () => {
    await ready();
    choose(file('a.png'), file('b.png'), file('c.png'), file('d.png'));
    expect(await within(chips()).findByText('Podés adjuntar hasta 3 archivos por mensaje.')).toBeTruthy();
    await waitFor(() => expect(uploadCalls()).toHaveLength(3));
  });
});

describe('sending with files', () => {
  it('sends the ids of the uploaded files, shows them in the sent message and clears the chips', async () => {
    render(<VantiosChat username="Lucía" />);
    await openPanel();
    await waitFor(() => expect(attachButton()).not.toBeNull());
    choose(file('foto.png', 2048), file('informe.pdf', 3 * 1024, 'application/pdf'));
    await waitFor(() => expect(within(chips()).getAllByText(/KB$/)).toHaveLength(2));
    fireEvent.change(textarea(), { target: { value: 'Resumí lo adjunto' } });
    fireEvent.keyDown(textarea(), { key: 'Enter' });
    await waitFor(() => expect(runCalls()).toHaveLength(1));
    expect(runCalls()[0].body).toMatchObject({
      text: 'Resumí lo adjunto',
      attachmentIds: ['a1', 'a2'],
    });
    const sent = await screen.findByTestId('vantios-message-user');
    const files = within(sent).getByRole('list', { name: 'Archivos adjuntos' });
    expect(within(files).getByText('foto.png')).toBeTruthy();
    expect(within(files).getByText('2 KB')).toBeTruthy();
    expect(within(files).getByText('informe.pdf')).toBeTruthy();
    // The composer is empty again and nothing was deleted: the files belong to the message now.
    expect(screen.queryAllByRole('list', { name: 'Archivos adjuntos' })).toHaveLength(1);
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
  });

  it('a message without files has no attachmentIds', async () => {
    render(<VantiosChat username="Lucía" />);
    await openPanel();
    fireEvent.change(textarea(), { target: { value: 'hola' } });
    fireEvent.keyDown(textarea(), { key: 'Enter' });
    await waitFor(() => expect(runCalls()).toHaveLength(1));
    expect(Object.keys(runCalls()[0].body as object)).toEqual(['text', 'context']);
  });
});

describe('a message of files only (S9)', () => {
  const send = () => screen.getByRole('button', { name: 'Enviar' }) as HTMLButtonElement;

  async function ready() {
    render(<VantiosChat username="Lucía" />);
    await openPanel();
    await waitFor(() => expect(attachButton()).not.toBeNull());
  }

  it('enables send with a file and no text, and keeps it disabled with neither', async () => {
    await ready();
    expect(send().disabled).toBe(true);
    fireEvent.change(textarea(), { target: { value: '   ' } });
    expect(send().disabled).toBe(true);
    choose(file('foto.png', 2048));
    await waitFor(() => expect(within(chips()).getByText('2 KB')).toBeTruthy());
    expect(send().disabled).toBe(false);
    // Removing the only file brings the old rule back.
    fireEvent.click(within(chips()).getByRole('button', { name: 'Quitar foto.png' }));
    await waitFor(() => expect(send().disabled).toBe(true));
  });

  it('keeps send disabled while the file is still uploading', async () => {
    uploads = ['hold'];
    await ready();
    choose(file('foto.png', 2048));
    await waitFor(() => expect(uploadCalls()).toHaveLength(1));
    expect(send().disabled).toBe(true);
    held.forEach((release) => release());
    await waitFor(() => expect(send().disabled).toBe(false));
  });

  it('sends the ids with an empty text and shows the files without a text', async () => {
    await ready();
    choose(file('foto.png', 2048));
    await waitFor(() => expect(within(chips()).getByText('2 KB')).toBeTruthy());
    fireEvent.click(send());
    await waitFor(() => expect(runCalls()).toHaveLength(1));
    expect(runCalls()[0].body).toMatchObject({ text: '', attachmentIds: ['a1'] });
    const sent = await screen.findByTestId('vantios-message-user');
    const files = within(sent).getByRole('list', { name: 'Archivos adjuntos' });
    expect(within(files).getByText('foto.png')).toBeTruthy();
    expect(sent.querySelector('.vantios-bub')?.textContent).toBe('foto.png2 KB');
  });
});

describe('helpers', () => {
  it('formats sizes with the Argentine decimal comma', () => {
    expect(formatSize(12)).toBe('12 B');
    expect(formatSize(1536)).toBe('1,5 KB');
    expect(formatSize(1024)).toBe('1 KB');
    expect(formatSize(MIB)).toBe('1 MB');
    expect(formatSize(5 * MIB + MIB / 4)).toBe('5,3 MB');
  });

  it('validates extension, emptiness and size before any upload', () => {
    expect(validateFile({ name: 'a.PNG', size: 10 }, 1)).toBeNull();
    expect(validateFile({ name: 'a.md', size: MIB }, 1)).toBeNull();
    expect(validateFile({ name: 'a.md', size: MIB + 1 }, 1)).toMatch(/máximo es 1 MB/);
    expect(validateFile({ name: 'a.gif', size: 10 }, 1)).toMatch(/no se puede adjuntar/);
    expect(validateFile({ name: 'sin-extension', size: 10 }, 1)).toMatch(/no se puede adjuntar/);
    expect(validateFile({ name: 'vacio.txt', size: 0 }, 1)).toBe('«vacio.txt» está vacío.');
  });

  it('takes Excel and CSV, offers them in the picker and says how to save an old Excel', async () => {
    expect(validateFile({ name: 'lista.XLSX', size: 10 }, 1)).toBeNull();
    expect(validateFile({ name: 'lista.csv', size: 10 }, 1)).toBeNull();
    expect(validateFile({ name: 'lista.xls', size: 10 }, 1)).toBe(
      '«lista.xls» es del formato viejo (.xls). Abrilo, guardalo como .xlsx y volvé a adjuntarlo.',
    );
    expect(validateFile({ name: 'a.exe', size: 10 }, 1)).toMatch(/Excel \(\.xlsx\), CSV/);
    // The server's own words for an old Excel reach the screen.
    const detail =
      'Este Excel es del formato viejo (.xls). Abrilo, guardalo como .xlsx y volvé a subirlo. No se guardó nada.';
    expect(errorText({ status: 415, code: 'VANTIOS_ATTACHMENT_TYPE', detail })).toBe(detail);
    render(<VantiosChat username="Lucía" />);
    await openPanel();
    await waitFor(() => expect(attachButton()).not.toBeNull());
    const offered = picker().accept.split(',');
    expect(offered).toContain('.xlsx');
    expect(offered).toContain('.csv');
  });

  it('shows the files of a stored conversation with their message', () => {
    const detail = {
      id: 't1',
      createdAt: '',
      updatedAt: '',
      messages: [
        {
          id: 'm1',
          role: 'user',
          content: 'mirá',
          toolTrace: [],
          createdAt: '',
          attachments: [{ id: 'a1', name: 'foto.png', kind: 'image', contentType: 'image/png', sizeBytes: 5 }],
        },
        { id: 'm2', role: 'assistant', content: 'listo', toolTrace: [], createdAt: '' },
      ],
    } as unknown as VantiosThreadDetailDto;
    const [user, assistant] = messagesFromThread(detail);
    expect(user.attachments).toEqual([{ id: 'a1', name: 'foto.png', sizeBytes: 5 }]);
    expect(assistant.attachments).toBeUndefined();
  });
});
