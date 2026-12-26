// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { downloadFile } from '../download';

const originalFetch = global.fetch;
const LOST = 'La conexión se cortó antes de terminar. No se descargó ningún archivo.';

describe('a download is a complete file or an error', () => {
  let clicked: string[];
  beforeEach(() => {
    clicked = [];
    URL.createObjectURL = vi.fn(() => 'blob:x');
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      clicked.push(this.download);
    });
  });
  afterEach(() => {
    global.fetch = originalFetch;
    vi.restoreAllMocks();
  });
  const answer = (res: Response | Error) => {
    global.fetch = vi.fn(async () => {
      if (res instanceof Error) throw res;
      return res;
    }) as unknown as typeof fetch;
  };
  const file = () =>
    new Response('abc', { headers: { 'content-disposition': 'attachment; filename="productos-2026-12-25.xlsx"' } });

  it('saves the file under the name the server gives', async () => {
    answer(file());
    await downloadFile('/x');
    expect(clicked).toEqual(['productos-2026-12-25.xlsx']);
  });

  it('saves nothing when the answer is cut in the middle', async () => {
    const res = file();
    res.blob = async () => {
      throw new TypeError('network error');
    };
    answer(res);
    await expect(downloadFile('/x')).rejects.toThrow(LOST);
    expect(clicked).toEqual([]);
  });

  it('saves nothing without a connection, with a server failure or with an answer that is no file', async () => {
    for (const res of [new TypeError('failed'), new Response('{}', { status: 502 }), new Response('{"ok":true}')]) {
      answer(res);
      await expect(downloadFile('/x')).rejects.toThrow(LOST);
    }
    expect(clicked).toEqual([]);
  });

  it('says why the server refused', async () => {
    const message = 'Son más de 50.000 registros y no entran en un solo archivo. Filtrá la lista y exportá por partes. No se generó ningún archivo.';
    answer(new Response(JSON.stringify({ code: 'EXPORT_TOO_LARGE', message }), { status: 422 }));
    await expect(downloadFile('/x')).rejects.toThrow(message);
    expect(clicked).toEqual([]);
  });
});

describe('a busy refusal of a download', () => {
  it('says its own sentence and code, not a cut connection', async () => {
    const message = 'Estamos guardando otros datos en este momento. Probá de nuevo en unos segundos.';
    global.fetch = vi.fn(async () => new Response(JSON.stringify({ code: 'BUSY', message }), { status: 503 })) as unknown as typeof fetch;
    await expect(downloadFile('/x')).rejects.toMatchObject({ message, code: 'BUSY' });
    global.fetch = originalFetch;
  });
});
