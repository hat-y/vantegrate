// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import type { LabInstructionsDto, LabTestEstimateDto } from '@vantegrate/api-types';
import { ALL, at, button, click, ENTER, input, open, type, USED, type Route } from './harness';

const router = vi.hoisted(() => ({ pushed: [] as string[] }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: (href: string) => router.pushed.push(href) }),
  usePathname: () => '/setup/laboratorio/agentes',
  useSearchParams: () => new URLSearchParams(window.location.search),
}));

const CURRENCY = '- "moneda" es el código ISO. El signo "$" solo es ARS.';
const CUIT = '- El CUIT tiene 11 dígitos.';
const TODAY = `${CURRENCY}\n${CUIT}`;
const MINE = `${CURRENCY.replace('solo es ARS.', 'es siempre ARS.')}\n${CUIT}`;

const version = (over: Partial<LabInstructionsDto> = {}): LabInstructionsDto => ({
  id: 'v1',
  name: 'Moneda en pesos',
  rules: MINE,
  revision: 2,
  createdAt: '2026-12-28T15:00:00Z',
  updatedAt: '2026-12-29T15:00:00Z',
  inUse: false,
  ...over,
});

const listOf =
  (...versions: LabInstructionsDto[]): Route =>
  () => ({ body: { current: { rules: TODAY }, versions } });

/** The server with these versions, the first of them also read by its id. */
const routes = (over: Record<string, Route> = {}, mine = version()): Record<string, Route> => ({
  'GET /instructions': listOf(mine),
  'GET /instructions/v1': () => ({ body: mine }),
  ...over,
});

const problem = (status: number, code: string, detail: string, pointer?: string) => ({
  status,
  body: { code, detail, ...(pointer ? { errors: [{ pointer, detail }] } : {}) },
});

const table = () => screen.findByRole('table', { name: /^Instrucciones/ });
const rows = async () => {
  await screen.findByText('Las de hoy');
  return within(await table()).getAllByRole('row').slice(1);
};
const rules = () => screen.findByRole<HTMLTextAreaElement>('textbox', { name: 'Reglas' });
const changes = () => screen.findByRole('region', { name: 'Qué cambia' });
const dialog = async () => within(await screen.findByRole('dialog'));
const search = () => new URLSearchParams(window.location.search);

beforeEach(() => {
  at('&vista=instrucciones');
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:doc', revokeObjectURL: () => undefined }));
});
afterEach(() => {
  router.pushed.length = 0;
  cleanup();
  vi.unstubAllGlobals();
});

describe('Laboratorio › Instrucciones: la lista (S55)', () => {
  it('is a tab between Probar and Casos, kept in the address, for who only enters too', async () => {
    at('&vista=casos');
    open(routes(), [ENTER]);
    await screen.findByRole('tab', { name: 'Instrucciones' });
    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual(['Instrucciones', 'Casos', 'Pruebas']);
    fireEvent.click(screen.getByRole('tab', { name: 'Instrucciones' }));
    expect(search().get('vista')).toBe('instrucciones');
    await screen.findByText('Moneda en pesos');
  });

  it('puts «Las de hoy» first and in use, then what each version changes, its last test and when it was edited', async () => {
    const lastTest = { id: 't1', status: 'finished', verdict: 'better', createdAt: '2026-12-29T15:00:00Z' };
    open({
      'GET /instructions': listOf(
        version({ lastTest: lastTest as never }),
        version({ id: 'v2', name: 'Sin CUIT', rules: CURRENCY }),
      ),
    });
    const [today, mine, other] = await rows();
    expect(today.textContent).toContain('Las de hoy');
    expect(today.textContent).toContain('En uso');
    expect(within(today).queryByRole('button', { name: /Acciones/ })).toBeNull();
    expect(mine.textContent).toContain('Cambia «moneda»');
    expect(mine.textContent).toContain('29/12/2026');
    expect(other.textContent).toContain('1 regla borrada');
    expect(other.textContent).toContain('Sin probar');
    fireEvent.click(within(mine).getByRole('button', { name: 'Conviene' }));
    expect(search().get('prueba')).toBe('t1');
  });

  it('opens «Las de hoy» to be read only', async () => {
    open(routes());
    await click('Las de hoy');
    expect(search().get('version')).toBe('hoy');
    const box = await rules();
    expect(box.value).toBe(TODAY);
    expect(box.readOnly).toBe(true);
    for (const name of ['Guardar', 'Volver a las de hoy', 'Probar con una factura']) {
      expect(screen.queryByRole('button', { name })).toBeNull();
    }
  });

  it('deletes after asking, and recovers from the deleted ones', async () => {
    const gone = version({ deletedAt: '2026-12-30T15:00:00Z' });
    let deleted = false;
    const { posts } = open({
      'GET /instructions': () => listOf(...(deleted ? [] : [version()]))(undefined as never),
      'GET /instructions?deleted=true': () => listOf(...(deleted ? [gone] : []))(undefined as never),
      'POST /instructions/v1/delete': () => ((deleted = true), { body: gone }),
      'POST /instructions/v1/restore': () => ((deleted = false), { body: version() }),
    });
    await click('Acciones de «Moneda en pesos»');
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Eliminar' }));
    const confirm = await dialog();
    expect(confirm.getByText(/La podés recuperar desde Eliminadas/)).toBeTruthy();
    expect(posts()).toHaveLength(0);
    fireEvent.click(confirm.getByRole('button', { name: 'Eliminar' }));
    await screen.findByText('Versión eliminada.');
    await waitFor(() => expect(screen.queryByText('Moneda en pesos')).toBeNull());
    fireEvent.change(screen.getByLabelText('Ver'), { target: { value: 'deleted' } });
    expect(screen.queryByText('Las de hoy')).toBeNull();
    await click('Recuperar');
    await screen.findByText('Versión recuperada.');
    expect(posts().map((p) => [p.url, p.body])).toEqual([
      ['/instructions/v1/delete', {}],
      ['/instructions/v1/restore', {}],
    ]);
  });

  it('says why a deleted one cannot come back', async () => {
    const detail = 'Ya hay una versión con ese nombre.';
    open({
      'GET /instructions': listOf(),
      'GET /instructions?deleted=true': listOf(version({ deletedAt: '2026-12-30T15:00:00Z' })),
      'POST /instructions/v1/restore': () => problem(409, 'LAB_INSTRUCTIONS_NAME_TAKEN', detail),
    });
    fireEvent.change(await screen.findByLabelText('Ver'), { target: { value: 'deleted' } });
    await click('Recuperar');
    expect((await screen.findByRole('alert')).textContent).toBe(detail);
  });
});

describe('Laboratorio › Instrucciones: el editor (S55)', () => {
  it('starts a new version with the text of today, saves it and stays on it', async () => {
    const created = version({ id: 'v9', name: 'Nueva', rules: TODAY, revision: 1 });
    const { posts } = open(
      routes({ 'POST /instructions': () => ({ status: 201, body: created }), 'GET /instructions/v9': () => ({ body: created }) }),
    );
    await click('Nueva versión');
    expect(search().get('version')).toBe('nueva');
    expect((await rules()).value).toBe(TODAY);
    expect((await changes()).textContent).toContain('Sin cambios respecto de las de hoy.');
    await type('Nombre', 'Nueva');
    await click('Guardar');
    await waitFor(() => expect(search().get('version')).toBe('v9'));
    expect(posts().map((p) => [p.method, p.url, p.body])).toEqual([
      ['POST', '/instructions', { name: 'Nueva', rules: TODAY }],
    ]);
    await screen.findByText('Guardado.');
  });

  it('does not bring back who left before the new one was saved', async () => {
    at('&vista=instrucciones&version=nueva');
    let answer!: () => void;
    open(
      routes({
        'POST /instructions': () =>
          new Promise((done) => (answer = () => done({ status: 201, body: version({ id: 'v9' }) }))),
      }),
    );
    await type('Nombre', 'Nueva');
    await click('Guardar');
    await waitFor(() => expect(answer).toBeTruthy());
    // As «Atrás» does.
    at('&vista=casos');
    fireEvent.popState(window);
    await screen.findByText('Todavía no hay casos');
    await act(async () => answer());
    expect(search().get('vista')).toBe('casos');
    expect(screen.queryByText('Guardado.')).toBeNull();
  });

  it('shows today’s and this version’s text of each changed rule, the removed words too', async () => {
    at('&vista=instrucciones&version=v1');
    open(routes({}, version({ rules: CURRENCY.replace('solo es ARS.', 'es siempre ARS.') })));
    const panel = await changes();
    expect(panel.textContent).toContain('Regla cambiada: «moneda»');
    expect(panel.textContent).toContain('Hoy');
    expect(panel.textContent).toContain('En esta versión');
    expect([...panel.querySelectorAll('del')].map((d) => d.textContent)).toEqual([
      expect.stringContaining('solo'),
      expect.stringContaining(CUIT),
    ]);
    expect(panel.querySelector('ins')?.textContent).toContain('siempre');
    expect(panel.textContent).toContain('Regla borrada');
    // Not by colour alone: the marks are also said.
    expect(panel.textContent).toContain('se borra:');
    expect(panel.textContent).toContain('se agrega:');
  });

  it('follows what is typed and goes back to the text of today', async () => {
    at('&vista=instrucciones&version=v1');
    open(routes());
    fireEvent.change(await rules(), { target: { value: `${MINE}\n- Los sellos no cuentan.` } });
    await waitFor(async () => expect((await changes()).textContent).toContain('Los sellos no cuentan.'));
    await click('Volver a las de hoy');
    fireEvent.click((await dialog()).getByRole('button', { name: 'Reemplazar' }));
    expect((await rules()).value).toBe(TODAY);
    await waitFor(async () => expect((await changes()).textContent).toContain('Sin cambios'));
  });

  it('saves with the revision it read, and only when something changed', async () => {
    at('&vista=instrucciones&version=v1');
    const { posts } = open(routes({ 'PUT /instructions/v1': () => ({ body: version({ name: 'Otra', revision: 3 }) }) }));
    expect((await button('Guardar')).disabled).toBe(true);
    await type('Nombre', 'Otra');
    await click('Guardar');
    await screen.findByText('Guardado.');
    expect(posts().map((p) => [p.method, p.body])).toEqual([['PUT', { name: 'Otra', rules: MINE, revision: 2 }]]);
    expect((await button('Guardar')).disabled).toBe(true);
  });

  it('says at its field what the server refuses, and keeps what was typed', async () => {
    at('&vista=instrucciones&version=v1');
    let answer = problem(409, 'LAB_INSTRUCTIONS_NAME_TAKEN', 'Ya hay una versión con ese nombre.');
    open(routes({ 'PUT /instructions/v1': () => answer }));
    await type('Nombre', 'Repetida');
    await click('Guardar');
    const name = await input('Nombre');
    await waitFor(() => expect(name.getAttribute('aria-invalid')).toBe('true'));
    expect(document.getElementById(name.getAttribute('aria-describedby')!)?.textContent).toBe(
      'Ya hay una versión con ese nombre.',
    );
    expect(name.value).toBe('Repetida');
    answer = problem(422, 'VALIDATION_ERROR', 'Escribí al menos una regla.', '/rules');
    fireEvent.change(await rules(), { target: { value: ' ' } });
    await click('Guardar');
    await screen.findByText('Escribí al menos una regla.');
    expect((await rules()).getAttribute('aria-invalid')).toBe('true');
  });

  it('says how far past the limits it is, only when it is', async () => {
    at('&vista=instrucciones&version=v1');
    open(routes());
    expect(screen.queryByText(/Te pasaste/)).toBeNull();
    fireEvent.change(await rules(), { target: { value: 'a'.repeat(20_003) } });
    await screen.findByText('Te pasaste por 3 caracteres.');
    await type('Nombre', 'b'.repeat(81));
    await screen.findByText('Te pasaste por 1 carácter.');
  });

  it('keeps what was typed when another person changed it, and offers the current one', async () => {
    at('&vista=instrucciones&version=v1');
    let current = version();
    open(
      routes({
        'GET /instructions/v1': () => ({ body: current }),
        'PUT /instructions/v1': () =>
          problem(409, 'LAB_INSTRUCTIONS_CHANGED', 'Otra persona cambió esta versión.'),
      }),
    );
    await type('Nombre', 'Mía');
    current = version({ name: 'De otra persona', revision: 3 });
    await click('Guardar');
    await screen.findByText('Otra persona cambió esta versión.');
    expect((await input('Nombre')).value).toBe('Mía');
    await click('Cargar la versión actual');
    await waitFor(async () => expect((await input('Nombre')).value).toBe('De otra persona'));
  });

  it('asks before leaving with changes, and not without them', async () => {
    at('&vista=instrucciones&version=v1');
    open(routes());
    await rules();
    const unload = () => {
      const event = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(unload()).toBe(false);
    await type('Nombre', 'Mía');
    expect(unload()).toBe(true);
    fireEvent.click(screen.getByRole('link', { name: 'Lectura de facturas' }));
    const confirm = await dialog();
    expect(confirm.getByText('¿Salir sin guardar?')).toBeTruthy();
    fireEvent.click(confirm.getByRole('button', { name: 'Salir' }));
    expect(router.pushed).toEqual(['/setup/laboratorio/agentes?agente=arconte-reading&vista=instrucciones']);
  });
});

const reading = (inUse: boolean, currency: string) => ({
  model: USED,
  inUse,
  fields: [
    { field: 'supplierName', value: 'Corralón Norte' },
    { field: 'currency', value: currency },
  ],
  lines: [],
  costMicroUsd: 1200,
});

describe('Laboratorio › Instrucciones: probar con una factura (S54)', () => {
  const choose = async () =>
    fireEvent.change(await input('Elegir documento'), {
      target: { files: [new File(['%PDF-1'], 'factura.pdf', { type: 'application/pdf' })] },
    });

  it('reads the file with today’s and with what is on screen, without saving, and shows what differs', async () => {
    at('&vista=instrucciones&version=v1');
    const { posts } = open(
      routes({ 'POST /arconte/read': () => ({ body: { results: [reading(true, 'USD'), reading(false, 'ARS')] } }) }),
    );
    fireEvent.change(await rules(), { target: { value: `${MINE}\n- Nueva.` } });
    await click('Probar con una factura');
    await choose();
    await click('Leer');
    const read = await screen.findByRole('table', { name: 'Lo que leyó cada una' });
    expect(within(read).getAllByRole('columnheader').map((h) => h.textContent)).toEqual([
      'Dato',
      'Las de hoy',
      'Esta versión',
    ]);
    expect(within(read).getByRole('row', { name: /Moneda/ }).textContent).toBe('MonedaDistintoUSDARS');
    expect(screen.queryByRole('button', { name: /Guardar como caso/ })).toBeNull();
    expect(posts().map((p) => [p.url, p.body])).toEqual([
      ['/arconte/read', { base64: btoa('%PDF-1'), rules: `${MINE}\n- Nueva.`, compare: true }],
    ]);
    fireEvent.change(await rules(), { target: { value: MINE } });
    await screen.findByText('El texto cambió después de esta lectura.');
  });

  it('says what the server refuses in the rules, and leads to Ajustes at the cap', async () => {
    at('&vista=instrucciones&version=v1');
    let answer = problem(400, 'VALIDATION_ERROR', 'Las reglas son demasiado largas.', '/rules');
    open(routes({ 'POST /arconte/read': () => answer }));
    await click('Probar con una factura');
    await choose();
    await click('Leer');
    await screen.findByText('Las reglas son demasiado largas.');
    answer = problem(409, 'LAB_CAP_REACHED', 'Se llegó al tope del mes.');
    await click('Leer');
    await screen.findByRole('link', { name: 'Ir a Ajustes' });
  });

  it('is offered, like the test with the invoices, only to who may run', async () => {
    at('&vista=instrucciones&version=v1');
    open(routes(), [ENTER]);
    await button('Guardar');
    expect(screen.queryByRole('button', { name: 'Probar con una factura' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Probar con mis facturas' })).toBeNull();
  });
});

const estimate: LabTestEstimateDto = {
  cases: 30,
  invoices: 30,
  readings: 180,
  costMicroUsd: 210_000,
  models: [
    { model: USED, inUse: true, readings: 90 },
    { model: USED, inUse: false, readings: 90 },
  ],
  overMaximum: false,
  overMonth: false,
  monthLeftMicroUsd: 40_000_000,
  invoicesForCheaper: 30,
};

describe('Laboratorio › Nueva prueba: qué cambia (S52)', () => {
  const testing = (over: Record<string, Route> = {}) =>
    routes({
      'POST /tests/estimate': () => ({ body: estimate }),
      'POST /tests': () => ({ status: 201, body: { id: 't9' } }),
      ...over,
    });

  it('opens from a saved version with it chosen, and starts the test with it and no model', async () => {
    at('&vista=instrucciones&version=v1');
    const { posts } = open(testing());
    await click('Probar con mis facturas');
    const modal = await dialog();
    expect(modal.getByRole<HTMLInputElement>('radio', { name: 'Las instrucciones' }).checked).toBe(true);
    await waitFor(() => expect((modal.getByLabelText('Versión') as HTMLSelectElement).value).toBe('v1'));
    expect(modal.queryByRole('combobox', { name: 'Modelo a probar' })).toBeNull();
    await modal.findByText('Entre las dos, unos US$ 0,21. Sin contar las confirmaciones.');
    fireEvent.click(modal.getByRole('button', { name: 'Empezar prueba' }));
    await waitFor(() => expect(search().get('prueba')).toBe('t9'));
    expect(posts().map((p) => p.body)).toEqual([{ instructionsId: 'v1', group: 'reserved', maxCostCents: 500 }]);
  });

  it('is offered only for what is saved', async () => {
    at('&vista=instrucciones&version=v1');
    open(testing());
    expect((await button('Probar con mis facturas')).disabled).toBe(false);
    await type('Nombre', 'Mía');
    expect((await button('Probar con mis facturas')).disabled).toBe(true);
    expect(screen.getByText('Guardá para probarla con tus facturas.')).toBeTruthy();
  });

  it('starts with the model from Pruebas, and asks for one version when the instructions are chosen', async () => {
    at('&vista=pruebas');
    const { posts, sent } = open(testing());
    await click('Nueva prueba');
    const modal = await dialog();
    expect(modal.getByRole<HTMLInputElement>('radio', { name: 'El modelo' }).checked).toBe(true);
    expect(modal.getByRole('combobox', { name: 'Modelo a probar' })).toBeTruthy();
    fireEvent.click(modal.getByRole('radio', { name: 'Las instrucciones' }));
    const start = modal.getByRole<HTMLButtonElement>('button', { name: 'Empezar prueba' });
    expect(start.disabled).toBe(true);
    await modal.findByRole('option', { name: 'Moneda en pesos' });
    fireEvent.change(modal.getByLabelText('Versión'), { target: { value: 'v1' } });
    await waitFor(() =>
      expect(sent.filter((s) => s.url === '/tests/estimate').at(-1)?.body).toEqual({
        instructionsId: 'v1',
        group: 'reserved',
        maxCostCents: 500,
      }),
    );
    fireEvent.click(modal.getByRole('radio', { name: 'El modelo' }));
    expect(modal.getByRole('combobox', { name: 'Modelo a probar' })).toBeTruthy();
    expect(posts()).toHaveLength(0);
  });

  it('leads to the tab when there is no version yet', async () => {
    at('&vista=pruebas');
    open(testing({ 'GET /instructions': listOf() }), ALL);
    await click('Nueva prueba');
    const modal = await dialog();
    fireEvent.click(modal.getByRole('radio', { name: 'Las instrucciones' }));
    await modal.findByText('Todavía no hay versiones.');
    fireEvent.click(modal.getByRole('button', { name: 'Ir a Instrucciones' }));
    expect(search().get('vista')).toBe('instrucciones');
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
