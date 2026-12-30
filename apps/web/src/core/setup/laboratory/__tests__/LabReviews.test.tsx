// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, screen, within } from '@testing-library/react';
import { focusManager } from '@tanstack/react-query';
import type { LabReviewDetailDto, LabReviewDto } from '@vantegrate/api-types';
import { at, button, click, input, open, type, USED, type Route } from './harness';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => undefined }),
  usePathname: () => '/setup/laboratorio/agentes',
  useSearchParams: () => new URLSearchParams(window.location.search),
}));

const row = (id: string, over: Partial<LabReviewDto> = {}): LabReviewDto =>
  ({ id, fileName: `${id}.pdf`, state: 'to-review', createdAt: '2026-12-20T12:00:00Z', ...over }) as LabReviewDto;
const detail = (id: string, over: Partial<LabReviewDto> = {}, extra: Partial<LabReviewDetailDto> = {}): LabReviewDetailDto => ({
  summary: row(id, over),
  contentType: 'application/pdf',
  fields: [
    { field: 'supplierName', value: 'Corralón Norte', read: 'Corralón Norte' },
    { field: 'totalAmount', value: '100.00', read: '100.00' },
  ],
  lines: [{ lineNumber: 1, description: 'Cemento', quantity: '1.0000', amount: '100.00' }],
  readModel: USED,
  ...extra,
});
const unread = (id: string, noReading: string) =>
  detail(id, { noReading: noReading as never }, { fields: [], lines: [], readModel: undefined });
const list = (...reviews: LabReviewDto[]) => ({
  body: {
    reviews,
    reading: reviews.filter((r) => r.state === ('reading' as never)).length,
    toReview: reviews.filter((r) => r.state === ('to-review' as never)).length,
  },
});
const confirmed = (nextId: string | null, over: Record<string, unknown> = {}): Route => () => ({
  status: 201,
  body: { case: { summary: { group: 'improve' }, alsoMoved: 0 }, nextId, reading: 0, toReview: nextId ? 1 : 0, ...over },
});

beforeEach(() => at('&vista=casos'));
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  focusManager.setFocused(undefined);
  vi.unstubAllGlobals();
});

describe('Laboratorio › Por revisar (S45)', () => {
  it('lists them with their number, the ones being read and why one was not', async () => {
    open({
      'GET /cases/reviews': () =>
        list(
          row('a', { supplierName: 'Corralón Norte', documentNumber: '00001234', totalAmount: '100.00' }),
          row('b', { state: 'reading' as never }),
          row('c', { noReading: 'failed' as never }),
        ),
    });
    expect(await screen.findByRole('heading', { name: 'Por revisar (3)' })).toBeTruthy();
    const table = screen.getByRole('table', { name: 'Por revisar' });
    const text = (name: RegExp) => within(table).getByRole('row', { name }).textContent;
    expect(text(/a\.pdf/)).toBe('a.pdfCorralón Norte · 00001234 · 100,00Lista para revisar');
    expect(text(/b\.pdf/)).toContain('Leyendo…');
    expect(text(/c\.pdf/)).toContain('No se leyó: el modelo no contestó.');
    fireEvent.click(within(table).getByRole('button', { name: 'a.pdf' }));
    expect(window.location.search).toContain('revisar=a');
  });

  it('asks again while something is being read, not with the tab hidden, and stops after', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let state = 'reading';
    const { gets } = open({ 'GET /cases/reviews': () => list(row('a', { state: state as never })) });
    await screen.findByText('Leyendo…');
    const wait = (ms = 3100) => act(() => vi.advanceTimersByTimeAsync(ms));
    await wait();
    expect(gets('/cases/reviews')).toBe(2);
    focusManager.setFocused(false);
    await wait(9000);
    expect(gets('/cases/reviews')).toBe(2);
    state = 'to-review';
    focusManager.setFocused(true);
    await screen.findByText('Lista para revisar');
    const asked = gets('/cases/reviews');
    await wait(9000);
    expect(gets('/cases/reviews')).toBe(asked);
  });

  it('shows the paper beside what was read; «Guardar y seguir» says the group and opens the next', async () => {
    at('&vista=casos&revisar=a');
    const { posts } = open({
      'GET /cases/reviews/a': () => ({ body: detail('a') }),
      'GET /cases/reviews/b': () => ({ body: detail('b') }),
      'POST /cases/reviews/a/confirm': confirmed('b'),
      'POST /cases/reviews/b/confirm': confirmed(null),
    });
    expect((await input('Proveedor')).value).toBe('Corralón Norte');
    expect(screen.getByTitle('Documento a.pdf').getAttribute('src')).toBe('/api/setup/lab/cases/reviews/a/file');
    await type('Total', '150');
    await click('Guardar y seguir');
    expect(await screen.findByText('Caso guardado en «Para ajustar».')).toBeTruthy();
    await screen.findByTitle('Documento b.pdf');
    expect(window.location.search).toContain('revisar=b');
    const body = posts()[0].body as { fields: unknown[]; lines: unknown[]; severe: boolean };
    expect(body.severe).toBe(false);
    expect(body.fields).toContainEqual({ field: 'totalAmount', value: '150.00' });
    expect(body.lines).toHaveLength(1);
    await click('Guardar y seguir');
    expect(await screen.findByText('Caso guardado en «Para ajustar». No quedan más por revisar.')).toBeTruthy();
    expect(window.location.search).not.toContain('revisar');
  });

  it('says what the QR of its file says, once it has been read (S57)', async () => {
    at('&vista=casos&revisar=a');
    let now = detail('a', { state: 'reading' as never }, { fields: [], lines: [], readModel: undefined });
    const fiscal = () => ({ body: { status: 'found', fields: [{ field: 'totalAmount', accepts: ['150.00'] }] } });
    open({
      'GET /cases/reviews/a': () => ({ body: now }),
      'GET /cases/reviews/a/fiscal-code': fiscal,
    });
    await screen.findByText('Se está leyendo. Los datos van a aparecer acá.');
    expect(screen.queryByText(/con el QR fiscal/)).toBeNull();
    cleanup();
    now = detail('a');
    open({ 'GET /cases/reviews/a': () => ({ body: now }), 'GET /cases/reviews/a/fiscal-code': fiscal });
    expect(await screen.findByText('1 dato no coincide con el QR fiscal')).toBeTruthy();
    await type('Total', '150');
    expect(screen.queryByText(/con el QR fiscal/)).toBeNull();
  });

  it('starts the next one at the top, and brings what was said into sight', async () => {
    at('&vista=casos&revisar=a');
    let top = 0;
    Object.defineProperty(document.documentElement, 'scrollTop', { configurable: true, get: () => top, set: (v) => (top = v) });
    const shown = vi.fn();
    Element.prototype.scrollIntoView = function (this: Element) {
      shown(this.textContent);
    };
    open({
      'GET /cases/reviews/a': () => ({ body: detail('a') }),
      'GET /cases/reviews/b': () => ({ body: detail('b') }),
      'POST /cases/reviews/a/confirm': confirmed('b'),
      'POST /cases/reviews/b/confirm': confirmed(null),
    });
    await input('Proveedor');
    top = 900;
    await click('Guardar y seguir');
    await screen.findByTitle('Documento b.pdf');
    expect(top).toBe(0);
    await click('Guardar y seguir');
    await screen.findByText('Caso guardado en «Para ajustar». No quedan más por revisar.');
    expect(shown).toHaveBeenLastCalledWith('Caso guardado en «Para ajustar». No quedan más por revisar.');
    delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    delete (document.documentElement as { scrollTop?: number }).scrollTop;
  });

  it('says what happened above the ones to review, not under them', async () => {
    open({
      'GET /cases?deleted=true': () => ({ body: { cases: [], improveInvoices: 0, reservedInvoices: 0 } }),
      'GET /cases/reviews?deleted=true': () => list(row('a', { deletedAt: '2026-12-21T00:00:00Z' })),
      'POST /cases/reviews/restore': () => ({ body: { changed: 1, alsoChanged: 0 } }),
    });
    fireEvent.change(await screen.findByLabelText('Ver'), { target: { value: 'deleted' } });
    await click('Recuperar');
    const said = await screen.findByText('Recuperado en «Por revisar».');
    const heading = screen.getByRole('heading', { name: 'Por revisar eliminados' });
    expect(said.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('says how many are still being read when there is no other ready', async () => {
    at('&vista=casos&revisar=a');
    open({
      'GET /cases/reviews/a': () => ({ body: detail('a') }),
      'POST /cases/reviews/a/confirm': confirmed(null, { reading: 2 }),
    });
    await input('Proveedor');
    await click('Guardar y seguir');
    expect(await screen.findByText('Caso guardado en «Para ajustar». No hay otro listo: quedan 2 leyéndose.')).toBeTruthy();
  });

  it.each(['GET', 'POST'])('already reviewed by somebody else (%s): says it and goes to the next', async (when) => {
    at('&vista=casos&revisar=a');
    const done = { status: 409, body: { code: 'LAB_REVIEW_DONE', detail: 'Este caso ya fue revisado y guardado.' } };
    open({
      'GET /cases/reviews': () => list(row('a'), row('b')),
      'GET /cases/reviews/a': () => (when === 'GET' ? done : { body: detail('a') }),
      'GET /cases/reviews/b': () => ({ body: detail('b') }),
      'POST /cases/reviews/a/confirm': () => done,
    });
    if (when === 'POST') {
      await input('Proveedor');
      await click('Guardar y seguir');
    }
    expect(await screen.findByText('Otra persona ya lo había revisado.')).toBeTruthy();
    await screen.findByTitle('Documento b.pdf');
    expect(window.location.search).toContain('revisar=b');
  });

  it.each([
    ['cap-reached', 'No se leyó: se llegó al tope del mes.', true],
    ['key-unavailable', 'No se leyó: la clave que paga no se puede usar.', true],
    ['failed', 'No se leyó: el modelo no contestó.', false],
    ['not-understood', 'No se leyó: lo que contestó el modelo no se entiende.', false],
    ['cut', 'No se leyó: se cortó antes de guardarse.', false],
    ['file-unavailable', 'No se leyó: no se pudo abrir el archivo.', false],
    ['cancelled', 'No se leyó: se eliminó antes de leerlo.', false],
  ])('%s has its own sentence and can be read again', async (reason, sentence, settings) => {
    at('&vista=casos&revisar=a');
    let now = unread('a', reason);
    const { posts } = open({
      'GET /cases/reviews/a': () => ({ body: now }),
      'POST /cases/reviews/a/read': () => {
        now = detail('a', { state: 'reading' as never }, { fields: [], lines: [], readModel: undefined });
        return { body: now };
      },
    });
    expect(await screen.findByText(sentence)).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Ir a Ajustes' }) !== null).toBe(settings);
    await click('Leer de nuevo');
    expect(await screen.findByText('Se está leyendo. Los datos van a aparecer acá.')).toBeTruthy();
    expect(posts().map((p) => p.url)).toEqual(['/cases/reviews/a/read']);
    expect((await button('Guardar y seguir')).disabled).toBe(true);
    expect((await input('Proveedor')).disabled).toBe(true);
    expect(screen.queryByRole('button', { name: 'Leer de nuevo' })).toBeNull();
  });

  it('offers no «Leer de nuevo» for one already read', async () => {
    at('&vista=casos&revisar=a');
    open({ 'GET /cases/reviews/a': () => ({ body: detail('a') }) });
    await input('Proveedor');
    expect(screen.queryByRole('button', { name: 'Leer de nuevo' })).toBeNull();
  });

  it('asks before reading again over what was typed', async () => {
    at('&vista=casos&revisar=a');
    const { posts } = open({ 'GET /cases/reviews/a': () => ({ body: unread('a', 'failed') }) });
    await type('Proveedor', 'A mano');
    await click('Leer de nuevo');
    const asked = await screen.findByRole('dialog');
    expect(within(asked).getByText('Lo que escribiste se pierde.')).toBeTruthy();
    expect(posts()).toEqual([]);
  });

  it('warns before leaving with unsaved changes', async () => {
    at('&vista=casos&revisar=a');
    open({ 'GET /cases/reviews/a': () => ({ body: detail('a') }) });
    await type('Proveedor', 'Otro');
    fireEvent.click(screen.getByRole('link', { name: 'Lectura de facturas' }));
    expect(within(await screen.findByRole('dialog')).getByText('Si salís, los cambios se pierden.')).toBeTruthy();
  });

  it('deletes after asking, and goes back to the list', async () => {
    at('&vista=casos&revisar=a');
    const { posts } = open({
      'GET /cases/reviews/a': () => ({ body: detail('a') }),
      'POST /cases/reviews/delete': () => ({ body: { changed: 1, alsoChanged: 0 } }),
    });
    await input('Proveedor');
    await click('Eliminar');
    const asked = await screen.findByRole('dialog');
    fireEvent.click(within(asked).getByRole('button', { name: 'Eliminar' }));
    expect(await screen.findByText('Caso eliminado.')).toBeTruthy();
    expect(posts().map((p) => [p.url, p.body])).toEqual([['/cases/reviews/delete', { ids: ['a'] }]]);
  });

  it('does not say «eliminado» for one somebody confirmed meanwhile', async () => {
    at('&vista=casos&revisar=a');
    let done = false;
    open({
      'GET /cases/reviews': () => list(row('b')),
      'GET /cases/reviews/a': () =>
        done ? { status: 409, body: { code: 'LAB_REVIEW_DONE' } } : { body: detail('a') },
      'GET /cases/reviews/b': () => ({ body: detail('b') }),
      'POST /cases/reviews/delete': () => {
        done = true;
        return { body: { changed: 0, alsoChanged: 0 } };
      },
    });
    await input('Proveedor');
    await click('Eliminar');
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Eliminar' }));
    expect(await screen.findByText('Otra persona ya lo había revisado.')).toBeTruthy();
    expect(screen.queryByText('Caso eliminado.')).toBeNull();
    await screen.findByTitle('Documento b.pdf');
  });

  it('recovers a deleted one from Eliminados', async () => {
    const { posts } = open({
      'GET /cases?deleted=true': () => ({ body: { cases: [], improveInvoices: 0, reservedInvoices: 0 } }),
      'GET /cases/reviews?deleted=true': () => list(row('a', { deletedAt: '2026-12-21T00:00:00Z' })),
      'POST /cases/reviews/restore': () => ({ body: { changed: 1, alsoChanged: 0 } }),
    });
    fireEvent.change(await screen.findByLabelText('Ver'), { target: { value: 'deleted' } });
    await click('Recuperar');
    expect(await screen.findByText('Recuperado en «Por revisar».')).toBeTruthy();
    expect(posts().map((p) => [p.url, p.body])).toEqual([['/cases/reviews/restore', { ids: ['a'] }]]);
  });
});

describe('Laboratorio › los grupos (S48)', () => {
  it('are counted in the box of the list, with nothing loose around it', async () => {
    const c = { id: 'c1', fileName: 'a.pdf', supplierName: 'Norte', group: 'improve', copies: 1, origin: 'upload' };
    open({ 'GET /cases': () => ({ body: { cases: [c], improveInvoices: 1, reservedInvoices: 0 } }) });
    const box = within(await screen.findByRole('region', { name: 'Casos' }));
    expect(await box.findByText('1 factura · 0 para decidir · 1 para ajustar')).toBeTruthy();
    expect(screen.queryByText(/se asigna solo|Hasta 50/)).toBeNull();
  });

  it('are not said with no case yet', async () => {
    open();
    expect(await screen.findByText('Todavía no hay casos')).toBeTruthy();
    expect(screen.queryByText(/para decidir ·/)).toBeNull();
  });
});
