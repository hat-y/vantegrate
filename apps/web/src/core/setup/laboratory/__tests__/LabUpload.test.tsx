// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { at, click, input, open, type Route } from './harness';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => undefined }),
  usePathname: () => '/setup/laboratorio/agentes',
  useSearchParams: () => new URLSearchParams(window.location.search),
}));

const pdf = (name: string, size = 5, kind = 'application/pdf') => {
  const file = new File(['%PDF-'], name, { type: kind });
  Object.defineProperty(file, 'size', { value: size });
  return file;
};
const many = (n: number) => Array.from({ length: n }, (_, i) => pdf(`f${i + 1}.pdf`));
const choose = async (files: File[]) =>
  fireEvent.change(await input('Subir facturas'), { target: { files } });
const uploads = (sent: { method: string; url: string; body?: Record<string, unknown> }[]) =>
  sent.filter((s) => s.method === 'POST' && s.url === '/cases/reviews').map((s) => s.body?.fileName);
const ok: Route = () => ({ status: 201, body: {} });
const skipped = () => within(screen.getByRole('list', { name: 'No se subieron' })).getAllByRole('listitem').map((li) => li.textContent);

beforeEach(() => at('&vista=casos'));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Laboratorio › subir facturas (S44)', () => {
  it('sends one after another and says how many are gone', async () => {
    const waiting: (() => void)[] = [];
    const { sent } = open({
      'POST /cases/reviews': () => new Promise((done) => waiting.push(() => done({ status: 201, body: {} }))),
    });
    await choose(many(3));
    expect(await screen.findByText('Subiendo 1 de 3…')).toBeTruthy();
    await waitFor(() => expect(waiting).toHaveLength(1));
    expect(uploads(sent)).toEqual(['f1.pdf']);
    act(() => waiting[0]());
    expect(await screen.findByText('Subiendo 2 de 3…')).toBeTruthy();
    await waitFor(() => expect(waiting).toHaveLength(2));
    act(() => waiting[1]());
    await waitFor(() => expect(waiting).toHaveLength(3));
    act(() => waiting[2]());
    expect(await screen.findByText('Se subieron 3 de 3.')).toBeTruthy();
    expect(sent.find((s) => s.method === 'POST')?.body).toEqual({ fileName: 'f1.pdf', base64: btoa('%PDF-') });
  });

  it('takes 50 at most: 51 are said and nothing is sent', async () => {
    // Never answered: 50 whole uploads take seconds on a slow machine and prove nothing more.
    const { posts } = open({ 'POST /cases/reviews': () => new Promise(() => undefined) });
    await choose(many(51));
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Elegiste 51 archivos y se pueden subir hasta 50 por vez. No se subió ninguno.',
    );
    expect(posts()).toEqual([]);
    await choose(many(50));
    expect(await screen.findByText('Subiendo 1 de 50…')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('sends nothing once the page is gone, not even the file it was preparing', async () => {
    const { posts } = open({ 'POST /cases/reviews': ok });
    // Held until the page is gone: a slow machine gets there on its own.
    let prepared: (() => void) | undefined;
    const read = FileReader.prototype.readAsDataURL;
    const held = vi.spyOn(FileReader.prototype, 'readAsDataURL').mockImplementation(function (this: FileReader, file) {
      prepared = () => read.call(this, file);
    });
    await choose(many(1));
    await waitFor(() => expect(prepared).toBeDefined());
    held.mockRestore();
    cleanup();
    const reader = new Promise((done) => {
      const after = new FileReader();
      after.onload = done;
      prepared!();
      after.readAsDataURL(many(1)[0]);
    });
    await reader;
    await new Promise((done) => setTimeout(done));
    expect(posts()).toEqual([]);
  });

  it('skips a repeated one, a wrong type and a big one with their reason, and goes on', async () => {
    const { sent } = open({
      'POST /cases/reviews': (s) =>
        s.body?.fileName === 'repetida.pdf'
          ? { status: 409, body: { code: 'LAB_CASE_DUPLICATE', detail: 'Ese archivo ya está en los casos.' } }
          : s.body?.fileName === 'rota.pdf'
            ? { status: 422, body: { code: 'VALIDATION_ERROR', errors: [{ pointer: '/base64', detail: 'El PDF está dañado.' }] } }
            : { status: 201, body: {} },
    });
    await choose([
      pdf('uno.pdf'),
      pdf('repetida.pdf'),
      pdf('notas.txt', 5, 'text/plain'),
      pdf('enorme.pdf', 4 * 1024 * 1024 + 1),
      pdf('rota.pdf'),
      pdf('dos.pdf'),
    ]);
    expect(await screen.findByText('Se subieron 2 de 6.')).toBeTruthy();
    expect(uploads(sent)).toEqual(['uno.pdf', 'repetida.pdf', 'rota.pdf', 'dos.pdf']);
    expect(skipped()).toEqual([
      'repetida.pdf: Ese archivo ya está en los casos.',
      'notas.txt: Subí un PDF o una imagen JPG, PNG o WebP.',
      'enorme.pdf: El archivo pesa más de 4 MB. Subilo con menor resolución.',
      'rota.pdf: El PDF está dañado.',
    ]);
    expect(screen.queryByRole('button', { name: 'Reintentar' })).toBeNull();
  });

  it('after a cut connection retries only the ones missing', async () => {
    let cut = true;
    const { sent } = open({
      'POST /cases/reviews': (s) => {
        if (cut && s.body?.fileName === 'f3.pdf') throw new TypeError('Failed to fetch');
        return { status: 201, body: {} };
      },
    });
    await choose(many(4));
    expect((await screen.findByRole('alert')).textContent).toBe('Se cortó la conexión. Faltan 2.');
    expect(screen.getByText('Se subieron 2 de 4.')).toBeTruthy();
    expect(uploads(sent)).toEqual(['f1.pdf', 'f2.pdf', 'f3.pdf']);
    cut = false;
    await click('Reintentar');
    expect(await screen.findByText('Se subieron 4 de 4.')).toBeTruthy();
    expect(uploads(sent)).toEqual(['f1.pdf', 'f2.pdf', 'f3.pdf', 'f3.pdf', 'f4.pdf']);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('after a cut connection, files chosen instead of retrying go with the ones missing', async () => {
    let cut = true;
    const { sent } = open({
      'POST /cases/reviews': (s) => {
        if (cut && s.body?.fileName === 'f2.pdf') throw new TypeError('Failed to fetch');
        return { status: 201, body: {} };
      },
    });
    await choose(many(3));
    expect(await screen.findByText('Se subió 1 de 3.')).toBeTruthy();
    cut = false;
    await choose(many(48));
    expect(screen.getByRole('button', { name: 'Reintentar' })).toBeTruthy();
    expect(screen.getByText(/Con esos serían 51 archivos/)).toBeTruthy();
    expect(uploads(sent)).toHaveLength(2);
    await choose([pdf('nueva.pdf')]);
    expect(await screen.findByText('Se subieron 4 de 4.')).toBeTruthy();
    expect(uploads(sent)).toEqual(['f1.pdf', 'f2.pdf', 'f2.pdf', 'f3.pdf', 'nueva.pdf']);
  });

  it('stops when there is no room for more, and names the ones left out', async () => {
    const { sent } = open({
      'POST /cases/reviews': (s) =>
        s.body?.fileName === 'f1.pdf'
          ? { status: 201, body: {} }
          : { status: 409, body: { code: 'LAB_CASES_FULL', detail: 'Ya hay 500 casos.' } },
    });
    await choose(many(3));
    expect(await screen.findByText('Se subió 1 de 3.')).toBeTruthy();
    expect(uploads(sent)).toEqual(['f1.pdf', 'f2.pdf']);
    expect(skipped()).toEqual(['f2.pdf: Ya hay 500 casos.', 'f3.pdf: Ya hay 500 casos.']);
  });

  it('takes the files dropped on the page', async () => {
    const { sent } = open({ 'POST /cases/reviews': ok });
    await input('Subir facturas');
    const dataTransfer = { files: many(2), types: ['Files'] };
    expect(fireEvent.dragOver(window, { dataTransfer })).toBe(false);
    fireEvent.drop(window, { dataTransfer });
    expect(await screen.findByText('Se subieron 2 de 2.')).toBeTruthy();
    expect(uploads(sent)).toEqual(['f1.pdf', 'f2.pdf']);
  });

  it('warns before leaving while uploading, and not after', async () => {
    let finish: (() => void) | undefined;
    open({
      'POST /cases/reviews': () => new Promise((done) => (finish = () => done({ status: 201, body: {} }))),
    });
    const leave = () => {
      const event = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    await choose(many(1));
    await waitFor(() => expect(leave()).toBe(true));
    const link = document.createElement('a');
    link.href = '/setup';
    document.body.appendChild(link);
    fireEvent.click(link);
    const asked = await screen.findByRole('dialog');
    expect(within(asked).getByText('Las facturas que faltan no se van a subir.')).toBeTruthy();
    fireEvent.click(within(asked).getByRole('button', { name: 'Seguir subiendo' }));
    link.remove();
    await waitFor(() => expect(finish).toBeDefined());
    act(() => finish!());
    await screen.findByText('Se subió 1 de 1.');
    expect(leave()).toBe(false);
  });

  const held = () => {
    const waiting: (() => void)[] = [];
    const opened = open({
      'POST /cases/reviews': () => new Promise((done) => waiting.push(() => done({ status: 201, body: {} }))),
    });
    const answer = async (n: number) => {
      for (let i = 0; i < n; i += 1) {
        await waitFor(() => expect(waiting.length).toBeGreaterThan(0));
        act(() => waiting.shift()!());
      }
    };
    return { ...opened, waiting, answer };
  };
  const drop = (files: File[]) => fireEvent.drop(window, { dataTransfer: { files, types: ['Files'] } });

  it('adds the files chosen or dropped while uploading to the same upload', async () => {
    const { sent, answer } = held();
    await choose(many(2));
    await screen.findByText('Subiendo 1 de 2…');
    expect((await input('Subir facturas')).disabled).toBe(false);
    await choose([pdf('elegida.pdf')]);
    drop([pdf('soltada.pdf')]);
    expect(await screen.findByText('Subiendo 1 de 4…')).toBeTruthy();
    await answer(4);
    expect(await screen.findByText('Se subieron 4 de 4.')).toBeTruthy();
    expect(uploads(sent)).toEqual(['f1.pdf', 'f2.pdf', 'elegida.pdf', 'soltada.pdf']);
  });

  it('says when the added ones pass the 50 of one upload, and takes none of them', async () => {
    held();
    await choose(many(49));
    await screen.findByText('Subiendo 1 de 49…');
    drop([pdf('a.pdf'), pdf('b.pdf')]);
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Con esos serían 51 archivos y se pueden subir hasta 50 por vez. Los que agregaste recién no se suben.',
    );
    expect(screen.getByText('Subiendo 1 de 49…')).toBeTruthy();
    drop([pdf('c.pdf')]);
    expect(await screen.findByText('Subiendo 1 de 50…')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  const duplicate = { status: 409, body: { code: 'LAB_CASE_DUPLICATE', detail: 'Ese archivo ya está en los casos.' } };

  it.each([
    ['the connection is cut', () => { throw new TypeError('Failed to fetch'); }],
    ['the server does not answer', () => ({ status: 504, body: {} })],
  ] as [string, Route][])('counts as uploaded the stored file whose answer was lost when %s', async (_, lose) => {
    const stored = new Set<unknown>(['vieja.pdf']);
    let cut = true;
    open({
      'POST /cases/reviews': (s) => {
        if (stored.has(s.body?.fileName)) return duplicate;
        stored.add(s.body?.fileName);
        if (cut && s.body?.fileName === 'f2.pdf') {
          cut = false;
          return lose(s);
        }
        return { status: 201, body: {} };
      },
    });
    await choose([pdf('f1.pdf'), pdf('f2.pdf'), pdf('vieja.pdf')]);
    await click('Reintentar');
    expect(await screen.findByText('Se subieron 2 de 3.')).toBeTruthy();
    expect(skipped()).toEqual(['vieja.pdf: Ese archivo ya está en los casos.']);
  });

  it('after a refusal that stored nothing, a repeated file is still said as repeated', async () => {
    let first = true;
    open({
      'POST /cases/reviews': () => {
        if (!first) return duplicate;
        first = false;
        return { status: 429, body: { code: 'RATE_LIMITED' } };
      },
    });
    await choose(many(1));
    await click('Reintentar');
    expect(await screen.findByText('Se subieron 0 de 1.')).toBeTruthy();
    expect(skipped()).toEqual(['f1.pdf: Ese archivo ya está en los casos.']);
  });

  it('keeps a case by hand and «Desde Arconte», also in the menu of the phone', async () => {
    open();
    await input('Subir facturas');
    expect(screen.getByRole('button', { name: 'Nuevo caso' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Desde Arconte' })).toBeTruthy();
    await click('Acciones de «Casos»');
    expect(screen.getAllByRole('menuitem').map((i) => i.textContent)).toEqual(['Nuevo caso', 'Desde Arconte']);
  });
});
