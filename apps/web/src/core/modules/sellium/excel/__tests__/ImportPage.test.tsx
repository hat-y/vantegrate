// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

const permissions = { current: new Set<string>() };
vi.mock('@/core/auth/useEffectivePermissions', () => ({
  useEffectivePermissions: () => ({ permissions: permissions.current, roleKey: null, loading: false, error: null }),
}));
const router = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(window.location.search),
  useRouter: () => router,
}));

import ImportPage from '../ImportPage';

const target = (key: string, label: string, required = false) => ({ key, label, kind: 'text', required, options: [], matches: key === 'sku' });
const column = (index: number, header: string, sample: string, field: string | null) => ({ index, header, samples: [sample], field });
const draft = {
  id: 'l1', object: 'Product', fileName: 'Lista de precios.xlsx', status: 'draft', expiresAt: '2026-12-26T00:00:00Z',
  sheets: [{ name: 'Hoja1', rows: 1248, tooLarge: false }], sheet: 0, headerRow: 3,
  columns: [column(0, 'Artículo', 'Taladro', 'Name'), column(1, 'Cod.', 'BRV-001', 'sku'), column(2, 'Obs.', 'Estante 4', null)],
  targets: [target('Name', 'Nombre', true), target('sku', 'SKU'), target('priceCents', 'Precio')],
  onExisting: 'update', result: null, undo: null,
};
const result = { created: 1102, updated: 143, unchanged: 0, skipped: 0, leftOut: 3, categoriesCreated: 2, savedAt: '2026-12-25T00:00:00Z' };
const saved = { ...draft, status: 'saved', sheets: [], columns: [], result };
const bad = {
  row: 37, action: 'problem', values: { Name: 'Disco', sku: 'BRV-233', priceCents: 'consultar' },
  problems: [{ field: 'priceCents', column: 'Precio lista', value: 'consultar', message: 'El precio no es un número.' }],
};
const review = {
  summary: { total: 1248, new: 1102, update: 143, unchanged: 0, skipped: 0, problems: 3, leftOut: 0 },
  newCategories: [{ name: 'Bulonería', rows: 4 }], rows: [bad], page: 1, pageSize: 50, totalRows: 3, problems: [],
};

type Call = { method: string; url: string; body?: unknown };
let calls: Call[];
/** One answer per `METHOD path`; a list is consumed in order, its last one stays. */
let answers: Record<string, unknown>;

class Problem {
  constructor(public status: number, public body: unknown) {}
}
const lost = new TypeError('failed to fetch');

beforeEach(() => {
  router.refresh.mockReset();
  calls = [];
  answers = { 'GET /': { items: [] }, 'GET /l1': draft, 'GET /l1/review': review, 'PATCH /l1': draft };
  permissions.current = new Set(['tool.sellium-import:execute', 'products:read', 'products:create', 'products:edit']);
  window.history.replaceState(null, '', '/sellium/products/import');
  global.fetch = vi.fn(async (input: string, init?: RequestInit) => {
    const url = new URL(input, 'http://x');
    const method = init?.method ?? 'GET';
    const path = url.pathname.replace('/api/sellium/imports', '') || '/';
    // The list of earlier loads is read on its own: the steps of a load are what is counted.
    if (!(method === 'GET' && path === '/')) calls.push({ method, url: path + url.search, body: typeof init?.body === 'string' ? JSON.parse(init.body) : init?.body });
    let answer = answers[`${method} ${path}`];
    if (Array.isArray(answer)) answer = answer.length > 1 ? answer.shift() : answer[0];
    if (answer instanceof Promise) answer = await answer;
    if (answer === undefined) throw new Error(`no answer for ${method} ${path}`);
    if (answer instanceof Error) throw answer;
    if (answer instanceof Problem) return new Response(JSON.stringify(answer.body), { status: answer.status });
    return new Response(JSON.stringify(answer), { status: 200 });
  }) as unknown as typeof fetch;
});
afterEach(cleanup);

const open = (query = '') => {
  window.history.replaceState(null, '', `/sellium/products/import${query}`);
  return render(<ImportPage object="Product" />);
};
const pick = (name = 'precios.xlsx', size = 10) => {
  const file = new File([new Uint8Array(size)], name);
  fireEvent.change(screen.getByLabelText('Elegir archivo'), { target: { files: [file] } });
};
const confirmButton = () => screen.findByRole('button', { name: /^Traer 1\.245 productos$/ });
const times = (method: string, path: string) => calls.filter((c) => c.method === method && c.url.split('?')[0] === path).length;

describe('the file', () => {
  it('uploads it, keeps the load in the address and shows the columns', async () => {
    answers['POST /'] = draft;
    open();
    pick();
    expect(await screen.findByRole('heading', { name: 'Decinos qué es cada columna' })).toBeTruthy();
    expect(window.location.search).toBe('?load=l1&step=columns');
    const body = calls[0].body as FormData;
    expect(body.get('object')).toBe('Product');
    expect((body.get('file') as File).name).toBe('precios.xlsx');
  });

  it('says why a file cannot be opened and offers another', async () => {
    answers['POST /'] = new Problem(422, { code: 'FILE_PASSWORD', message: 'El archivo tiene contraseña. Guardalo sin contraseña y volvé a subirlo. No se guardó nada.' });
    open();
    pick('precios.xls');
    expect((await screen.findByRole('alert')).textContent).toContain('No pudimos abrir «precios.xls»');
    expect(screen.getByRole('alert').textContent).toContain('El archivo tiene contraseña.');
    expect(screen.getByLabelText('Elegir archivo')).toBeTruthy();
  });

  it('does not send a file over 10 MB', async () => {
    open();
    pick('grande.csv', 10 * 1024 * 1024 + 1);
    expect((await screen.findByRole('alert')).textContent).toContain('más de 10 MB');
    expect(calls).toEqual([]);
  });

  it('is only for who may bring files in', () => {
    permissions.current = new Set(['products:read', 'products:create']);
    open();
    expect(screen.queryByLabelText('Elegir archivo')).toBeNull();
    expect(screen.getByText(/No tenés permiso para traer productos desde un archivo/)).toBeTruthy();
  });

  it('says a load that expired is gone', async () => {
    answers['GET /l1'] = new Problem(404, { code: 'IMPORT_NOT_FOUND', message: 'No encontré esa carga: puede haber vencido. Volvé a subir el archivo.' });
    open('?load=l1');
    expect((await screen.findByRole('alert')).textContent).toContain('puede haber vencido');
    fireEvent.click(screen.getByRole('button', { name: 'Elegir otro archivo' }));
    expect(screen.getByLabelText('Elegir archivo')).toBeTruthy();
    expect(window.location.search).toBe('');
  });
});

describe('columns and review', () => {
  it('marks the steps done and the present one', async () => {
    open('?load=l1&step=review');
    await confirmButton();
    const steps = within(screen.getByRole('list', { name: 'Pasos de la carga' })).getAllByRole('listitem');
    expect(steps.map((s) => s.getAttribute('aria-current'))).toEqual([null, null, 'step', null]);
    expect(steps.map((s) => Boolean(s.querySelector('svg')))).toEqual([true, true, false, false]);
    expect(steps[0].textContent).toBe('Archivo (hecho)');
  });

  it('calls the SKU «Código (SKU)»', async () => {
    open('?load=l1&step=columns');
    const select = await screen.findByLabelText('En Sellium, «Cod.»');
    expect(within(select).getByRole('option', { name: 'Código (SKU)' })).toBeTruthy();
  });

  it('writes every explanation whole, never cut nor only in a title', async () => {
    open('?load=l1&step=review');
    await confirmButton();
    const said = screen.getAllByText('«Precio lista» dice «consultar». El precio no es un número.')[0];
    expect(said.closest('[title]')).toBeNull();
    expect(said.closest('td')?.className ?? '').not.toMatch(/(^| )truncate( |$)/);
    expect(said.closest('td')?.className ?? '!whitespace-normal').toContain('!whitespace-normal');
  });

  it('says an empty cell has nothing', async () => {
    answers['GET /l1/review'] = { ...review, rows: [{ ...bad, problems: [{ field: 'Name', column: 'Artículo', value: '', message: 'Es obligatorio.' }] }] };
    open('?load=l1&step=review');
    await confirmButton();
    expect(screen.getAllByText('«Artículo» no tiene nada. Es obligatorio.').length).toBeGreaterThan(0);
  });

  it('a reload keeps the load: the corrections come from the server', async () => {
    open('?load=l1&step=columns');
    await screen.findByRole('heading', { name: 'Decinos qué es cada columna' });
    expect((screen.getByLabelText('En Sellium, «Artículo»') as HTMLSelectElement).value).toBe('Name');
  });

  it('saves a corrected column, and a field moves instead of being twice', async () => {
    open('?load=l1&step=columns');
    fireEvent.change(await screen.findByLabelText('En Sellium, «Obs.»'), { target: { value: 'sku' } });
    await waitFor(() => expect(times('PATCH', '/l1')).toBe(1));
    expect(calls.at(-1)!.body).toEqual({ mapping: { '0': 'Name', '1': null, '2': 'sku' } });
  });

  it('warns of a required column that is missing', async () => {
    answers['GET /l1'] = { ...draft, columns: [column(1, 'Cod.', 'BRV-001', 'sku')] };
    open('?load=l1&step=columns');
    expect((await screen.findByRole('alert')).textContent).toContain('No encontramos cuál es «Nombre»');
  });

  it('shows the figures and each problem, and nothing is saved yet', async () => {
    open('?load=l1&step=review');
    await confirmButton();
    expect(screen.getByText('Todavía no se guardó nada.')).toBeTruthy();
    expect(screen.getByText('Bulonería', { exact: false })).toBeTruthy();
    // Which column, what it says and how to fix it (S3).
    expect(screen.getAllByText('«Precio lista» dice «consultar». El precio no es un número.').length).toBeGreaterThan(0);
    expect(times('POST', '/l1/confirm')).toBe(0);
  });

  it('corrects a row there and sends only what changed', async () => {
    answers['PATCH /l1/rows/37'] = review;
    open('?load=l1&step=review');
    fireEvent.click((await screen.findAllByRole('button', { name: 'Corregir la fila 37' }))[0]);
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Precio'), { target: { value: '12,50' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Guardar la corrección' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(calls.find((c) => c.url === '/l1/rows/37')!.body).toEqual({ values: { priceCents: '12,50' } });
  });
});

describe('saving', () => {
  const save = async () => {
    open('?load=l1&step=review');
    fireEvent.click(await confirmButton());
  };

  it('sends the figures the person saw, once for a double click, and says to wait', async () => {
    let answer: (v: unknown) => void = () => {};
    answers['POST /l1/confirm'] = new Promise((r) => (answer = r));
    open('?load=l1&step=review');
    const button = await confirmButton();
    act(() => {
      button.click();
      button.click();
    });
    expect(screen.getByRole('status').textContent).toContain('Estamos guardando');
    expect(screen.getByRole('status').textContent).toContain('No cierres esta página');
    expect(window.location.search).toContain('saving=1');
    await act(async () => answer(saved));
    expect(await screen.findByRole('heading', { name: 'Listo: se trajeron 1.245 productos' })).toBeTruthy();
    expect(times('POST', '/l1/confirm')).toBe(1);
    expect(calls.find((c) => c.url === '/l1/confirm')!.body).toEqual({ expectedNew: 1102, expectedUpdate: 143, createCategories: true, leaveOutProblems: true });
    expect(window.location.search).toBe('?load=l1');
  });

  it('a lost answer asks before saying: it was saved', async () => {
    answers['POST /l1/confirm'] = lost;
    answers['PATCH /l1'] = new Problem(409, { code: 'IMPORT_ALREADY_SAVED', message: 'Esta carga ya se guardó.' });
    answers['GET /l1'] = [draft, saved];
    await save();
    expect(await screen.findByRole('heading', { name: 'Listo: se trajeron 1.245 productos' })).toBeTruthy();
    expect(screen.queryByText(/No se guardó ningún producto/)).toBeNull();
  });

  it('a lost answer asks before saying: nothing was saved', async () => {
    answers['POST /l1/confirm'] = [new Problem(502, { error: 'No se pudo contactar el servidor.' }), saved];
    await save();
    expect((await screen.findByRole('alert')).textContent).toContain('No se guardó ningún producto');
    fireEvent.click(screen.getByRole('button', { name: 'Probar de nuevo' }));
    expect(await screen.findByRole('heading', { name: 'Listo: se trajeron 1.245 productos' })).toBeTruthy();
  });

  it('while nobody answers it says it does not know, never that nothing was saved', async () => {
    answers['POST /l1/confirm'] = lost;
    answers['PATCH /l1'] = [lost, draft];
    await save();
    expect((await screen.findByRole('alert')).textContent).toContain('No sabemos todavía si se guardó');
    expect(screen.queryByText(/No se guardó/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Volver a preguntar' }));
    expect(await screen.findByText(/No se guardó ningún producto/)).toBeTruthy();
  });

  it('a reload in the middle of a save asks too', async () => {
    answers['PATCH /l1'] = lost;
    open('?load=l1&step=review&saving=1');
    expect((await screen.findByRole('alert')).textContent).toContain('No sabemos todavía si se guardó');
    expect(screen.queryByText('Todavía no se guardó nada.')).toBeNull();
  });

  it('a refused row is named and can be corrected there', async () => {
    answers['POST /l1/confirm'] = new Problem(409, {
      code: 'IMPORT_ROW_FAILED',
      message: 'Fila 37: Ya hay otro producto con ese SKU. No se guardó nada: corregila o dejala afuera y volvé a guardar.',
      errors: [{ pointer: '/rows/37', detail: 'x' }],
    });
    answers['PATCH /l1/rows/37'] = review;
    await save();
    expect((await screen.findByRole('alert')).textContent).toContain('Fila 37: Ya hay otro producto');
    fireEvent.click(within(screen.getByRole('alert')).getByRole('button', { name: 'Corregir la fila 37' }));
    expect(await screen.findByRole('dialog')).toBeTruthy();
  });
});

describe('after saving', () => {
  it('speaks of one row as one', async () => {
    answers['GET /l1'] = { ...saved, result: { ...result, leftOut: 1, categoriesCreated: 1 } };
    open('?load=l1');
    expect(await screen.findByRole('button', { name: 'Bajar la fila' })).toBeTruthy();
    expect(screen.getByText(/Quedó afuera 1 fila\./).textContent).toContain('Se creó 1 categoría.');
  });

  it('undoes the whole load and reports what was left alone', async () => {
    answers['GET /l1'] = saved;
    answers['POST /l1/undo'] = { ...saved, status: 'undone', undo: { deleted: 1101, restored: 143, leftAlone: [{ row: 9, name: 'Amoladora', reason: 'Se cambió después de la carga.' }] } };
    open('?load=l1');
    fireEvent.click(await screen.findByRole('button', { name: 'Deshacer la carga' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Deshacer' }));
    expect(await screen.findByRole('heading', { name: 'Deshicimos la carga' })).toBeTruthy();
    expect(screen.getByText(/A la papelera fueron 1\.101 registros/)).toBeTruthy();
    expect(screen.getByText(/Amoladora/).textContent).toContain('Se cambió después de la carga.');
  });

  it('a lost answer of the undo asks before saying', async () => {
    answers['GET /l1'] = saved;
    answers['POST /l1/undo'] = lost;
    answers['PATCH /l1'] = new Problem(409, { code: 'IMPORT_ALREADY_SAVED', message: 'Esta carga ya se guardó.' });
    open('?load=l1');
    fireEvent.click(await screen.findByRole('button', { name: 'Deshacer la carga' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Deshacer' }));
    expect((await screen.findByRole('alert')).textContent).toContain('No se deshizo nada');
  });
});

describe('the list opened next', () => {
  it('is asked again once the products are saved, and not before', async () => {
    let answer: (v: unknown) => void = () => {};
    answers['POST /l1/confirm'] = new Promise((r) => (answer = r));
    open('?load=l1&step=review');
    fireEvent.click(await confirmButton());
    expect(router.refresh).not.toHaveBeenCalled();
    await act(async () => answer(saved));
    await screen.findByRole('link', { name: 'Ver los productos' });
    expect(router.refresh).toHaveBeenCalledTimes(1);
  });

  it('is asked again when the answer of the save was lost', async () => {
    answers['POST /l1/confirm'] = lost;
    answers['PATCH /l1'] = new Problem(409, { code: 'IMPORT_ALREADY_SAVED', message: 'Esta carga ya se guardó.' });
    answers['GET /l1'] = [draft, saved];
    open('?load=l1&step=review');
    fireEvent.click(await confirmButton());
    await screen.findByRole('link', { name: 'Ver los productos' });
    expect(router.refresh).toHaveBeenCalledTimes(1);
  });

  it('is asked again once the load is undone', async () => {
    answers['GET /l1'] = saved;
    answers['POST /l1/undo'] = { ...saved, status: 'undone', undo: { deleted: 1101, restored: 143, leftAlone: [] } };
    open('?load=l1');
    const button = await screen.findByRole('button', { name: 'Deshacer la carga' });
    router.refresh.mockClear();
    fireEvent.click(button);
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Deshacer' }));
    await screen.findByRole('heading', { name: 'Deshicimos la carga' });
    expect(router.refresh).toHaveBeenCalledTimes(1);
  });

  it('is left alone when nothing was saved', async () => {
    answers['POST /l1/confirm'] = new Problem(502, { error: 'No se pudo contactar el servidor.' });
    open('?load=l1&step=review');
    fireEvent.click(await confirmButton());
    await screen.findByRole('alert');
    expect(router.refresh).not.toHaveBeenCalled();
  });
});

describe('the company is busy', () => {
  const BUSY = 'Estamos guardando otros datos en este momento. Probá de nuevo en unos segundos. No se guardó nada.';

  it('says it at once, without asking what happened, and tries again', async () => {
    answers['POST /l1/confirm'] = [new Problem(503, { code: 'BUSY', message: BUSY }), saved];
    open('?load=l1&step=review');
    fireEvent.click(await confirmButton());
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain(BUSY);
    expect(times('PATCH', '/l1')).toBe(0);
    fireEvent.click(within(alert).getByRole('button', { name: 'Probar de nuevo' }));
    expect(await screen.findByRole('heading', { name: 'Listo: se trajeron 1.245 productos' })).toBeTruthy();
  });

  it('the same for the undo', async () => {
    answers['GET /l1'] = saved;
    answers['POST /l1/undo'] = [new Problem(503, { code: 'BUSY', message: BUSY }), { ...saved, status: 'undone', undo: { deleted: 1, restored: 0, leftAlone: [] } }];
    open('?load=l1');
    fireEvent.click(await screen.findByRole('button', { name: 'Deshacer la carga' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Deshacer' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain(BUSY);
    expect(times('PATCH', '/l1')).toBe(0);
    fireEvent.click(within(alert).getByRole('button', { name: 'Probar de nuevo' }));
    expect(await screen.findByRole('heading', { name: 'Deshicimos la carga' })).toBeTruthy();
    expect(times('POST', '/l1/undo')).toBe(2);
  });
});

describe('numbers that read two ways («para mirar»)', () => {
  const message = 'Se puede leer de dos formas. Se va a guardar 1500,00; si querías 1500, escribilo sin separador.';
  const doubtful = {
    row: 8, action: 'new', values: { Name: 'Sierra', sku: 'S-1', priceCents: '1.500' }, problems: [],
    warnings: [{ field: 'priceCents', column: 'Precio lista', value: '1.500', message }],
  };
  const summary = (over: object) => ({ ...review.summary, ...over });
  const said = `«Precio lista» dice «1.500». ${message}`;

  it('says how many and shows them apart, without blocking', async () => {
    answers['GET /l1/review'] = { ...review, summary: summary({ problems: 0, warnings: 1 }), rows: [doubtful], totalRows: 1 };
    open('?load=l1&step=review');
    const button = await confirmButton();
    expect(screen.getByText('1 fila para mirar.').parentElement!.textContent).toContain('Se guarda igual');
    await waitFor(() => expect(calls.some((c) => c.url.includes('filter=warnings'))).toBe(true));
    expect(screen.getByRole('button', { name: 'Para mirar 1' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getAllByText(said)[0].className).toContain('text-status-warning');
    expect((button as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getAllByRole('button', { name: 'Corregir la fila 8' })[0]);
    expect(within(await screen.findByRole('dialog')).getByText(message)).toBeTruthy();
  });

  it('keeps the problems first, and says both figures', async () => {
    answers['GET /l1/review'] = { ...review, summary: summary({ warnings: 2 }) };
    open('?load=l1&step=review');
    await confirmButton();
    expect(screen.getByText('2 filas para mirar.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Con problemas 3' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button', { name: 'Para mirar 2' })).toBeTruthy();
  });

  it('says nothing when there are none', async () => {
    open('?load=l1&step=review');
    await confirmButton();
    expect(document.body.textContent).not.toMatch(/para mirar/i);
  });
});

describe('a review with nothing to correct', () => {
  it('opens on what will be saved, not on an empty list of problems', async () => {
    answers['GET /l1/review'] = { ...review, summary: { ...review.summary, problems: 0 }, rows: [], totalRows: 0 };
    open('?load=l1&step=review');
    await confirmButton();
    await waitFor(() => expect(calls.at(-1)!.url).toContain('filter=new'));
    expect(screen.getByRole('button', { name: 'Nuevos 1.102' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.queryByRole('button', { name: /Con problemas/ })).toBeNull();
    // One sentence for an empty list, not two.
    expect(screen.queryByText('Sin resultados')).toBeNull();
  });
});

describe('a load another request is writing (IMPORT_IN_PROGRESS)', () => {
  const running = () =>
    new Problem(409, {
      code: 'IMPORT_IN_PROGRESS',
      message: 'Esta carga todavía se está guardando o deshaciendo. Esperá unos segundos y volvé a abrirla para ver cómo terminó.',
    });
  const undone = { ...saved, status: 'undone', undo: { deleted: 1, restored: 0, leftAlone: [] } };
  const done = 'Listo: se trajeron 1.245 productos';
  // Fake time from the start: the page asks again on a timer.
  beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }));
  afterEach(() => vi.useRealTimers());
  const later = (ms = 3_000) => act(() => vi.advanceTimersByTimeAsync(ms));
  const noError = () => expect(screen.queryByRole('alert')).toBeNull();

  it('opened or reloaded in the middle: says it is being saved and asks until it ends', async () => {
    answers['GET /l1'] = [running(), running(), saved];
    open('?load=l1&step=review&saving=1');
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('Se está guardando'));
    noError();
    await later();
    await later();
    expect(await screen.findByRole('heading', { name: done })).toBeTruthy();
    const asked = times('GET', '/l1');
    await later(30_000);
    expect(times('GET', '/l1')).toBe(asked);
  });

  it('opened from another tab, not knowing which: says either, and shows the undone state', async () => {
    answers['GET /l1'] = [running(), undone];
    open('?load=l1');
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('se está guardando o deshaciendo'));
    // Leaving cancels nothing, and no step is marked as the one the person is on.
    expect(screen.getByRole('link', { name: 'Volver a la lista' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Cancelar' })).toBeNull();
    expect(screen.queryByRole('list', { name: 'Pasos de la carga' })).toBeNull();
    await later();
    expect(await screen.findByRole('heading', { name: 'Deshicimos la carga' })).toBeTruthy();
  });

  it('confirm: waits and says that nothing was saved only when the load is still a draft', async () => {
    answers['GET /l1'] = [draft, running(), draft];
    answers['POST /l1/confirm'] = running();
    open('?load=l1&step=review');
    fireEvent.click(await confirmButton());
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('Se está guardando'));
    await later();
    noError();
    await later();
    expect((await screen.findByRole('alert')).textContent).toContain('No se guardó ningún producto');
    expect(times('POST', '/l1/confirm')).toBe(1);
  });

  it('the probe of a lost answer may get it too', async () => {
    answers['POST /l1/confirm'] = lost;
    answers['PATCH /l1'] = running();
    answers['GET /l1'] = [draft, saved];
    open('?load=l1&step=review');
    fireEvent.click(await confirmButton());
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('Se está guardando'));
    noError();
    await later();
    expect(await screen.findByRole('heading', { name: done })).toBeTruthy();
  });

  it('undo: waits, and a load still saved was not undone', async () => {
    answers['GET /l1'] = [saved, running(), saved];
    answers['POST /l1/undo'] = running();
    open('?load=l1');
    fireEvent.click(await screen.findByRole('button', { name: 'Deshacer la carga' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Deshacer' }));
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('Se está deshaciendo'));
    await later();
    await later();
    expect((await screen.findByRole('alert')).textContent).toContain('No se deshizo nada');
  });

  it.each([
    ['the review', 'GET /l1/review', '?load=l1&step=review', async () => {}],
    ['a column change', 'PATCH /l1', '?load=l1&step=columns', async () => {
      fireEvent.change(await screen.findByLabelText('En Sellium, «Obs.»'), { target: { value: 'sku' } });
    }],
    ['a row correction', 'PATCH /l1/rows/37', '?load=l1&step=review', async () => {
      fireEvent.click((await screen.findAllByRole('button', { name: 'Corregir la fila 37' }))[0]);
      fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Dejar la fila afuera' }));
    }],
  ])('%s waits too', async (_name, request, query, act_) => {
    answers['GET /l1'] = [draft, saved];
    answers[request] = running();
    open(query);
    await act_();
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('guardando o deshaciendo'));
    expect(screen.queryByRole('dialog')).toBeNull();
    noError();
    await later();
    expect(await screen.findByRole('heading', { name: done })).toBeTruthy();
  });

  it('stops asking when the page is left', async () => {
    answers['GET /l1'] = running();
    const page = open('?load=l1');
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('guardando o deshaciendo'));
    await later();
    const asked = times('GET', '/l1');
    expect(asked).toBeGreaterThan(1);
    page.unmount();
    await later(30_000);
    expect(times('GET', '/l1')).toBe(asked);
  });

  it('after a couple of minutes says so and leaves a button to look again', async () => {
    answers['GET /l1'] = running();
    open('?load=l1&step=review&saving=1');
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('Se está guardando'));
    await later(125_000);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Todavía no terminó');
    expect(alert.textContent).not.toMatch(/No se guardó/);
    const asked = times('GET', '/l1');
    await later(30_000);
    expect(times('GET', '/l1')).toBe(asked);
    answers['GET /l1'] = saved;
    fireEvent.click(within(alert).getByRole('button', { name: 'Volver a mirar' }));
    expect(await screen.findByRole('heading', { name: done })).toBeTruthy();
  });
});

describe('another load is being saved (IMPORT_BUSY) or the company is busy (BUSY)', () => {
  const OTHER = 'Hay otra carga guardándose en este momento. Esperá unos segundos y probá de nuevo.';
  const busy = (code: string, message: string) => new Problem(code === 'BUSY' ? 503 : 409, { code, message });

  it.each([
    ['IMPORT_BUSY', `${OTHER} No se guardó nada.`],
    ['IMPORT_BUSY', OTHER],
    ['BUSY', 'Estamos guardando otros datos en este momento. Probá de nuevo en unos segundos.'],
  ])('%s on confirm: its sentence as it comes, and try again', async (code, message) => {
    answers['POST /l1/confirm'] = [busy(code, message), saved];
    open('?load=l1&step=review');
    fireEvent.click(await confirmButton());
    const alert = await screen.findByRole('alert');
    expect(alert.querySelector('p')!.textContent).toBe(message);
    expect(alert.textContent!.match(/No se guardó/g)?.length ?? 0).toBeLessThanOrEqual(1);
    fireEvent.click(within(alert).getByRole('button', { name: 'Probar de nuevo' }));
    expect(await screen.findByRole('heading', { name: 'Listo: se trajeron 1.245 productos' })).toBeTruthy();
  });

  it('on undo too', async () => {
    answers['GET /l1'] = saved;
    answers['POST /l1/undo'] = [busy('IMPORT_BUSY', `${OTHER} No se deshizo nada.`), { ...saved, status: 'undone' }];
    open('?load=l1');
    fireEvent.click(await screen.findByRole('button', { name: 'Deshacer la carga' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Deshacer' }));
    const alert = await screen.findByRole('alert');
    expect(alert.querySelector('p')!.textContent).toBe(`${OTHER} No se deshizo nada.`);
    fireEvent.click(within(alert).getByRole('button', { name: 'Probar de nuevo' }));
    expect(await screen.findByRole('heading', { name: 'Deshicimos la carga' })).toBeTruthy();
  });

  it('on a column change and on the upload, the same request again', async () => {
    answers['PATCH /l1'] = [busy('BUSY', OTHER), draft];
    open('?load=l1&step=columns');
    fireEvent.change(await screen.findByLabelText('En Sellium, «Obs.»'), { target: { value: 'sku' } });
    const alert = await screen.findByRole('alert');
    fireEvent.click(within(alert).getByRole('button', { name: 'Probar de nuevo' }));
    await waitFor(() => expect(times('PATCH', '/l1')).toBe(2));
    expect(calls.at(-1)!.body).toEqual(calls.at(-2)!.body);
    cleanup();
    calls = [];
    answers['POST /'] = [busy('BUSY', OTHER), draft];
    open();
    pick();
    fireEvent.click(within(await screen.findByRole('alert')).getByRole('button', { name: 'Probar de nuevo' }));
    expect(await screen.findByRole('heading', { name: 'Decinos qué es cada columna' })).toBeTruthy();
  });
});

describe('«Reintentar» after a load that failed to open', () => {
  const refused = () => new Problem(403, { code: 'FORBIDDEN', message: 'No tenés permiso para ver esta carga.' });
  const running = () => new Problem(409, { code: 'IMPORT_IN_PROGRESS', message: 'Esta carga todavía se está guardando.' });
  beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }));
  afterEach(() => vi.useRealTimers());

  it.each([
    ['a file uploaded now', ''],
    ['a file uploaded after an older load in the address', '?load=old'],
  ])('opens the load that failed: %s', async (_name, query) => {
    answers['GET /old'] = { ...draft, id: 'old' };
    answers['POST /'] = draft;
    answers['POST /l1/confirm'] = running();
    answers['GET /l1'] = [refused(), saved];
    open(query);
    if (query) fireEvent.click(await screen.findByRole('button', { name: 'Elegir otro archivo' }));
    pick();
    fireEvent.click(await screen.findByRole('button', { name: /^Revisar/ }));
    fireEvent.click(await confirmButton());
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('Se está guardando'));
    await act(() => vi.advanceTimersByTimeAsync(3_000));
    fireEvent.click(await screen.findByRole('button', { name: 'Reintentar' }));
    expect(await screen.findByRole('heading', { name: 'Listo: se trajeron 1.245 productos' })).toBeTruthy();
    expect(window.location.search).toBe('?load=l1');
  });
});

describe('the pages of the review', () => {
  const rows = (n: number) => ({ ...bad, row: n });
  const of = (totalRows: number, page: number, row: number[]) => ({
    ...review, summary: { ...review.summary, problems: totalRows }, rows: row.map(rows), page, totalRows,
  });
  /** Answers by the page and filter asked. */
  const serve = (byQuery: (query: string) => unknown) => {
    const before = global.fetch;
    global.fetch = vi.fn(async (input: string, init?: RequestInit) => {
      const url = new URL(input, 'http://x');
      if (url.pathname.endsWith('/review')) {
        calls.push({ method: 'GET', url: url.pathname.replace('/api/sellium/imports', '') + url.search });
        return new Response(JSON.stringify(await byQuery(url.search)), { status: 200 });
      }
      return before(input, init);
    }) as unknown as typeof fetch;
  };

  it('goes back to the last page there is when the only row of the last one is corrected', async () => {
    let total = 51;
    serve((query) =>
      query.includes('page=2') ? of(total, 2, total > 50 ? [60] : []) : of(total, 1, [37]),
    );
    answers['PATCH /l1/rows/60'] = review;
    open('?load=l1&step=review');
    fireEvent.click(await screen.findByRole('button', { name: 'Siguiente' }));
    fireEvent.click((await screen.findAllByRole('button', { name: 'Corregir la fila 60' }))[0]);
    total = 50;
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Dejar la fila afuera' }));
    expect((await screen.findAllByRole('button', { name: 'Corregir la fila 37' })).length).toBeGreaterThan(0);
    expect(screen.queryByText('Ninguna fila tiene problemas.')).toBeNull();
    expect(calls.at(-1)!.url).toContain('page=1');
  });

  it('shows the last one asked, whatever order the answers arrive in', async () => {
    let late: (v: unknown) => void = () => {};
    serve((query) => {
      if (query.includes('filter=new')) return new Promise((resolve) => (late = resolve));
      return { ...review, rows: [rows(query.includes('filter=update') ? 80 : 37)] };
    });
    open('?load=l1&step=review');
    await confirmButton();
    fireEvent.click(screen.getByRole('button', { name: 'Nuevos 1.102' }));
    fireEvent.click(screen.getByRole('button', { name: 'Se actualizan 143' }));
    await screen.findAllByRole('button', { name: 'Corregir la fila 80' });
    await act(async () => {
      late({ ...review, rows: [rows(99)] });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(screen.queryByRole('button', { name: 'Corregir la fila 99' })).toBeNull();
    expect(screen.getAllByRole('button', { name: 'Corregir la fila 80' }).length).toBeGreaterThan(0);
  });
});

describe('earlier loads', () => {
  const item = { id: 'l1', fileName: 'Lista de precios.xlsx', status: 'saved', savedAt: '2026-12-25T15:05:00Z', expiresAt: '2027-01-24T15:05:00Z', created: 1102, updated: 1 };
  const undone = { ...item, id: 'l0', fileName: 'vieja.csv', status: 'undone', created: 1, updated: 0 };
  const section = () => screen.findByRole('region', { name: 'Cargas anteriores' });

  it('lists them under the file and «Ver» opens that one with its undo', async () => {
    answers['GET /'] = { items: [item, undone] };
    answers['GET /l1'] = saved;
    open();
    const list = await section();
    expect(list.textContent).toContain('Tus cargas de productos de los últimos 30 días.');
    const [first, second] = within(list).getAllByRole('listitem');
    expect(first.textContent).toContain('Lista de precios.xlsx');
    expect(first.textContent).toMatch(/25\/12\/2026,? 12:05/);
    expect(first.textContent).toContain('1.102 nuevos, 1 actualizado');
    expect(first.textContent).not.toContain('Deshecha');
    expect(second.textContent).toContain('1 nuevo, 0 actualizados');
    expect(second.textContent).toContain('Deshecha');
    fireEvent.click(within(first).getByRole('button', { name: /^Ver Lista de precios\.xlsx/ }));
    expect(await screen.findByRole('button', { name: 'Deshacer la carga' })).toBeTruthy();
    expect(window.location.search).toBe('?load=l1');
    expect(screen.queryByRole('region', { name: 'Cargas anteriores' })).toBeNull();
  });

  it('shows nothing without loads', async () => {
    const answered = vi.fn();
    answers['GET /'] = { get items() { answered(); return []; } };
    open();
    await waitFor(() => expect(answered).toHaveBeenCalled());
    expect(screen.queryByText('Cargas anteriores')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('a list that cannot be read still lets the person choose a file, and can be retried', async () => {
    answers['GET /'] = [new Problem(500, {}), { items: [item] }];
    answers['POST /'] = draft;
    open();
    expect((await screen.findByRole('alert')).textContent).toContain('No pudimos leer tus cargas anteriores');
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect((await section()).textContent).toContain('Lista de precios.xlsx');
    expect(screen.queryByRole('alert')).toBeNull();
    pick();
    expect(await screen.findByRole('heading', { name: 'Decinos qué es cada columna' })).toBeTruthy();
  });

  it('is read again when the file is asked for again', async () => {
    answers['GET /'] = { items: [undone] };
    answers['GET /l1'] = { ...saved, status: 'undone', undo: { deleted: 1, restored: 0, leftAlone: [] } };
    open('?load=l1');
    fireEvent.click(await screen.findByRole('button', { name: 'Traer otro archivo' }));
    expect((await section()).textContent).toContain('vieja.csv');
  });

  it('a file still being read does not take over the load that was opened', async () => {
    let answer: (v: unknown) => void = () => {};
    answers['POST /'] = new Promise((resolve) => (answer = resolve));
    answers['GET /'] = { items: [item] };
    answers['GET /l1'] = saved;
    open();
    pick();
    fireEvent.click(await screen.findByRole('button', { name: /^Ver / }));
    await screen.findByRole('button', { name: 'Deshacer la carga' });
    await act(async () => answer({ ...draft, id: 'l2' }));
    expect(window.location.search).toBe('?load=l1');
    expect(screen.getByRole('button', { name: 'Deshacer la carga' })).toBeTruthy();
  });
});

describe('products without a code', () => {
  const choice = () => screen.queryByRole('checkbox', { name: 'Buscar por nombre los productos sin código' });

  it('offers to look them up by name only when some row may have none', async () => {
    open('?load=l1&step=columns');
    await screen.findByRole('heading', { name: 'Decinos qué es cada columna' });
    expect(choice()).toBeNull();
    cleanup();
    answers['GET /l1'] = { ...draft, matchByNameApplies: true };
    open('?load=l1&step=columns');
    await screen.findByRole('heading', { name: 'Decinos qué es cada columna' });
    const box = choice() as HTMLInputElement;
    expect(box.checked).toBe(false);
    expect(document.getElementById(box.getAttribute('aria-describedby')!)?.textContent).toContain('mismo nombre');
    fireEvent.click(box);
    await waitFor(() => expect(times('PATCH', '/l1')).toBe(1));
    expect(calls.at(-1)!.body).toEqual({ matchByName: true });
  });

  it('says in the review how many come without a code and what bringing them again would do', async () => {
    answers['GET /l1/review'] = { ...review, withoutCode: 12 };
    open('?load=l1&step=review');
    await confirmButton();
    expect(screen.getByText('12 productos vienen sin código (SKU). Si traés este archivo otra vez, se crean repetidos, salvo que los busques por nombre.')).toBeTruthy();
    cleanup();
    answers['GET /l1'] = { ...draft, matchByName: true, matchByNameApplies: true };
    answers['GET /l1/review'] = { ...review, withoutCode: 1 };
    open('?load=l1&step=review');
    await confirmButton();
    expect(screen.getByText('1 producto viene sin código (SKU): se busca por nombre.')).toBeTruthy();
  });

  it('tells how many customers without identification nor e-mail would be repeated, with no choice by name', async () => {
    answers['GET /l1'] = { ...draft, object: 'Customer' };
    answers['GET /l1/review'] = { ...review, withoutCode: 2 };
    permissions.current = new Set(['tool.sellium-import:execute', 'customers:read', 'customers:create', 'customers:edit']);
    window.history.replaceState(null, '', '/sellium/customers/import?load=l1&step=review');
    render(<ImportPage object="Customer" />);
    await screen.findByRole('button', { name: 'Traer 1.245 clientes' });
    expect(screen.getByText('2 clientes vienen sin identificación ni correo. Si traés este archivo otra vez, se crean repetidos.')).toBeTruthy();
    expect(choice()).toBeNull();
  });
});

describe('categories alone', () => {
  const columns = [column(0, 'Rubro', 'Herramientas', 'Name'), column(1, 'Detalle', 'De mano', 'description')];
  const categories = {
    ...draft, object: 'Category', columns, sheets: [{ name: 'Hoja1', rows: 3, tooLarge: false }],
    targets: [target('Name', 'Nombre', true), target('description', 'Descripción'), target('displayOrder', 'Orden')],
  };
  const reviewed = {
    summary: { total: 3, new: 2, update: 1, unchanged: 0, skipped: 0, problems: 0, leftOut: 0 },
    newCategories: [], rows: [{ row: 2, action: 'new', values: { Name: 'Herramientas' }, problems: [] }],
    page: 1, pageSize: 50, totalRows: 1, problems: [],
  };
  const show = (query: string) => {
    window.history.replaceState(null, '', `/sellium/categories/import${query}`);
    render(<ImportPage object="Category" />);
  };
  beforeEach(() => {
    permissions.current = new Set(['tool.sellium-import:execute', 'categories:read', 'categories:create']);
    answers['GET /l1'] = categories;
    answers['GET /l1/review'] = reviewed;
  });

  it('is only for who may create or edit categories', () => {
    permissions.current = new Set(['tool.sellium-import:execute', 'products:create', 'categories:read']);
    show('');
    expect(screen.queryByLabelText('Elegir archivo')).toBeNull();
    expect(screen.getByText('No tenés permiso para traer categorías desde un archivo.')).toBeTruthy();
  });

  it('uploads them and lists the earlier loads of categories', async () => {
    answers['GET /'] = { items: [{ id: 'l0', fileName: 'Rubros.csv', status: 'saved', savedAt: '2026-12-25T00:00:00Z', expiresAt: '2027-01-24T00:00:00Z', created: 2, updated: 1 }] };
    answers['POST /'] = categories;
    show('');
    expect(await screen.findByText(/2 nuevas, 1 actualizada/)).toBeTruthy();
    expect(screen.getByText('Tus cargas de categorías de los últimos 30 días.')).toBeTruthy();
    pick('rubros.csv');
    await screen.findByRole('heading', { name: 'Decinos qué es cada columna' });
    expect((calls[0].body as FormData).get('object')).toBe('Category');
  });

  it('asks what to do with the ones that exist, by their name', async () => {
    show('?load=l1&step=columns');
    expect(await screen.findByText('Si una categoría ya existe en Sellium (por su nombre)')).toBeTruthy();
    expect(screen.getByRole('radio', { name: 'Actualizar esa categoría con los datos del archivo (una celda vacía no borra nada)' })).toBeTruthy();
    expect(screen.getByRole('radio', { name: 'Dejarla como está y traer solo las nuevas' })).toBeTruthy();
    expect(screen.queryByRole('checkbox')).toBeNull();
  });

  it('reviews them without a code column', async () => {
    show('?load=l1&step=review');
    expect(await screen.findByRole('button', { name: 'Traer 3 categorías' })).toBeTruthy();
    expect(screen.getByText('categorías nuevas')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Nuevas 2' })).toBeTruthy();
    expect(screen.getAllByText('Es nueva').length).toBeGreaterThan(0);
    expect(screen.queryByText(/Código/)).toBeNull();
    expect(screen.queryByText('—')).toBeNull();
  });

  it('says how the load ended', async () => {
    answers['GET /l1'] = { ...categories, status: 'saved', result: { ...result, created: 2, updated: 1, leftOut: 0, categoriesCreated: 0 } };
    show('?load=l1');
    expect(await screen.findByRole('heading', { name: 'Listo: se trajeron 3 categorías' })).toBeTruthy();
    expect(screen.getByText('2 nuevas y 1 actualizadas.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Ver las categorías' }).getAttribute('href')).toBe('/sellium/categories');
  });
});
