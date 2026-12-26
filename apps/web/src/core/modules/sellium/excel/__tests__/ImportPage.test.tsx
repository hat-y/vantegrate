// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

const permissions = { current: new Set<string>() };
vi.mock('@/core/auth/useEffectivePermissions', () => ({
  useEffectivePermissions: () => ({ permissions: permissions.current, roleKey: null, loading: false, error: null }),
}));
vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams(window.location.search) }));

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
  calls = [];
  answers = { 'GET /l1': draft, 'GET /l1/review': review, 'PATCH /l1': draft };
  permissions.current = new Set(['tool.sellium-import:execute', 'products:read', 'products:create', 'products:edit']);
  window.history.replaceState(null, '', '/sellium/products/import');
  global.fetch = vi.fn(async (input: string, init?: RequestInit) => {
    const url = new URL(input, 'http://x');
    const method = init?.method ?? 'GET';
    const path = url.pathname.replace('/api/sellium/imports', '') || '/';
    calls.push({ method, url: path + url.search, body: typeof init?.body === 'string' ? JSON.parse(init.body) : init?.body });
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
