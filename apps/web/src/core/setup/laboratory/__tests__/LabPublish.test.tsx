// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { focusManager } from '@tanstack/react-query';
import type { LabCurrentInstructionsDto, LabInstructionsDto, LabTestDetailDto } from '@vantegrate/api-types';
import { ALL, at, button, click, open, USED, type Route } from './harness';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => undefined }),
  usePathname: () => '/setup/laboratorio/agentes',
  useSearchParams: () => new URLSearchParams(window.location.search),
}));
const brand = vi.hoisted(() => ({ name: 'Bravik' as string | null }));
vi.mock('@/core/auth/clientBrand', () => ({
  useClientBrand: () => (brand.name ? { name: brand.name } : null),
}));

const PUBLISH = 'tool.agent-lab-publish:execute';
const GRANTS = [...ALL, PUBLISH];

const ORIGINALS = '- "moneda" es el código ISO. El signo "$" solo es ARS.\n- El CUIT tiene 11 dígitos.';
const PESOS = ORIGINALS.replace('solo es ARS.', 'es siempre ARS.');
const EMPTY = `${ORIGINALS}\n- Un importe que no figura es null.`;

const nothing: LabCurrentInstructionsDto = {
  rules: ORIGINALS,
  originals: true,
  originalRules: ORIGINALS,
  editedSince: false,
};
const pesosInForce: LabCurrentInstructionsDto = {
  rules: PESOS,
  originals: false,
  originalRules: ORIGINALS,
  publicationId: 'p1',
  instructionsId: 'v1',
  name: 'Moneda en pesos',
  since: '2026-12-30T15:00:00Z',
  publishedBy: 'Facundo Gayoso',
  editedSince: false,
};

const version = (over: Partial<LabInstructionsDto> = {}): LabInstructionsDto => ({
  id: 'v1',
  name: 'Moneda en pesos',
  rules: PESOS,
  revision: 2,
  createdAt: '2026-12-28T15:00:00Z',
  updatedAt: '2026-12-29T15:00:00Z',
  inUse: false,
  ...over,
});
const published = (over: Partial<NonNullable<LabInstructionsDto['published']>> = {}) => ({
  publicationId: 'p0',
  name: 'Vacío publicado',
  rules: EMPTY,
  publishedAt: '2026-12-29T15:00:00Z',
  publishedBy: 'Ana',
  editedSince: false,
  ...over,
});
const other = (over: Partial<LabInstructionsDto> = {}) =>
  version({ id: 'v2', name: 'Vacío en vez de 0,00', rules: EMPTY, ...over });

const listOf =
  (current: unknown, ...versions: LabInstructionsDto[]): Route =>
  () => ({ body: { current, versions } });
/** With the earlier published texts nobody else offers. */
const listWith =
  (current: unknown, earlier: ReturnType<typeof published>[], ...versions: LabInstructionsDto[]): Route =>
  () => ({ body: { current, versions, earlier } });

const problem = (status: number, code: string, detail: string) => ({ status, body: { code, detail } });

const detail = (publish?: LabTestDetailDto['publish']): LabTestDetailDto => {
  const result = {
    model: USED,
    passed: 1,
    readings: 3,
    connectionErrors: 0,
    sentToReview: 0,
    silentErrors: 0,
    silentInvoices: 0,
    silentUpperPerMille: 95,
  };
  return {
    summary: {
      id: 't1',
      usedModel: USED,
      triedModel: USED,
      instructions: { id: 'v1', name: 'Moneda en pesos' },
      group: 'reserved',
      status: 'finished',
      verdict: 'better',
      reason: 'wins-more',
      casesFrom: 'group',
      models: [{ model: USED, verdict: 'better', reason: 'wins-more' }],
      cases: 30,
      invoices: 30,
      readingsDone: 180,
      readingsTotal: 180,
      costMicroUsd: 1000,
      unknownCosts: 0,
      maxCostCents: 500,
      createdAt: '2026-12-30T15:00:00Z',
    },
    comparable: 30,
    won: 7,
    lost: 0,
    marginPoints: 10,
    used: result,
    tried: result,
    fields: [],
    cases: [],
    results: [],
    instructionsRules: { current: ORIGINALS, tried: PESOS },
    ...(publish ? { publish } : {}),
  } as unknown as LabTestDetailDto;
};

const result = (body = detail({ canPublish: true }), over: Record<string, Route> = {}): Record<string, Route> => ({
  'GET /tests/t1': () => ({ body }),
  'GET /instructions': listOf(pesosInForce, version({ inUse: true })),
  ...over,
});

const dialog = async () => within(await screen.findByRole('dialog'));
const table = () => screen.findByRole('table', { name: /^Instrucciones/ });
const rows = async () => within(await table()).getAllByRole('row').slice(1);
const panelText = () => screen.findByRole('region', { name: 'Conviene' });
const rules = () => screen.findByRole<HTMLTextAreaElement>('textbox', { name: 'Reglas' });
const search = () => new URLSearchParams(window.location.search);
const absent = (name: string | RegExp) => expect(screen.queryByRole('button', { name })).toBeNull();
const phone = () => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(360);
};

beforeEach(() => {
  brand.name = 'Bravik';
  at('&vista=instrucciones');
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Laboratorio › Publicar desde el resultado (S67, S72)', () => {
  beforeEach(() => at('&vista=pruebas&prueba=t1'));

  it('publishes after showing the result and what changes, and goes to Instrucciones saying so', async () => {
    const { posts, gets } = open(
      result(undefined, { 'POST /publications': () => ({ status: 201, body: pesosInForce }) }),
      GRANTS,
    );
    await click('Publicar en Arconte');
    const confirm = await dialog();
    expect(confirm.getByRole('heading', { name: '¿Publicar «Moneda en pesos» en Arconte?' })).toBeTruthy();
    expect(
      confirm.getByText(
        'Arconte va a leer así desde la próxima factura de Bravik. Lo que ya leyó no cambia.',
      ),
    ).toBeTruthy();
    const text = screen.getByRole('dialog').textContent;
    expect(text).toContain('Conviene: en 30 facturas gana 7 y no pierde ninguna.');
    expect(text).toContain('Regla cambiada: «moneda»');
    expect(text).toContain('Podés volver a las anteriores cuando quieras.');
    expect(confirm.getByRole('button', { name: 'Cancelar' })).toBeTruthy();
    expect(posts()).toHaveLength(0);
    fireEvent.click(confirm.getByRole('button', { name: 'Publicar' }));
    await screen.findByText('«Moneda en pesos» publicada. Arconte ya lee con estas instrucciones.');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(search().get('vista')).toBe('instrucciones');
    expect(posts().map((p) => [p.url, p.body])).toEqual([['/publications', { testId: 't1' }]]);
    await screen.findByText('Publicada el 30/12/2026 por Facundo Gayoso');
    expect(gets('/instructions')).toBeGreaterThan(0);
  });

  it('says what it loses, and «de tu empresa» when the company has no name', async () => {
    brand.name = null;
    open(result({ ...detail({ canPublish: true }), lost: 2 }), GRANTS);
    await click('Publicar en Arconte');
    const confirm = await dialog();
    expect(confirm.getByText(/próxima factura de tu empresa\./)).toBeTruthy();
    expect(screen.getByRole('dialog').textContent).toContain('gana 7 y pierde 2.');
  });

  it('shows inside the window why the server refuses, and publishes nothing', async () => {
    const why = 'La versión cambió después de la prueba. Probala de nuevo.';
    let body = detail({ canPublish: true });
    open(
      {
        ...result(),
        'GET /tests/t1': () => ({ body }),
        'POST /publications': () => {
          body = detail({ canPublish: false, reason: 'version-changed' as never });
          return problem(409, 'LAB_PUBLISH_VERSION_CHANGED', why);
        },
      },
      GRANTS,
    );
    await click('Publicar en Arconte');
    fireEvent.click((await dialog()).getByRole('button', { name: 'Publicar' }));
    expect((await (await dialog()).findByRole('alert')).textContent).toBe(why);
    expect(search().get('vista')).toBe('pruebas');
    fireEvent.click((await dialog()).getByRole('button', { name: 'Cancelar' }));
    // What the test allows is asked again.
    await waitFor(() => absent('Publicar en Arconte'));
    await screen.findByText(why);
  });

  it('gives the focus back to the button on closing, without publishing', async () => {
    const { posts } = open(result(), GRANTS);
    const publish = await button('Publicar en Arconte');
    publish.focus();
    fireEvent.click(publish);
    await dialog();
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.activeElement).toBe(publish);
    expect(posts()).toHaveLength(0);
  });

  it('offers nothing and says nothing of it without the grant', async () => {
    open(result(detail({ canPublish: false, reason: 'version-changed' as never })), ALL);
    await panelText();
    absent('Publicar en Arconte');
    expect(screen.queryByText(/cambió después de la prueba/)).toBeNull();
    cleanup();
    open(result(), ALL);
    await panelText();
    absent('Publicar en Arconte');
  });

  it.each([
    ['version-changed', 'La versión cambió después de la prueba. Probala de nuevo.'],
    ['version-deleted', 'La versión que se probó está eliminada.'],
    ['rules-changed', 'Las instrucciones en uso ya no son las de la prueba. Probá de nuevo.'],
    ['model-changed', 'El modelo en uso ya no es el de la prueba. Probá de nuevo.'],
    ['in-use', 'Es la que está en uso.'],
  ])('says in one line why it can no longer be published: %s', async (reason, line) => {
    open(result(detail({ canPublish: false, reason: reason as never })), GRANTS);
    await screen.findByText(line);
    absent('Publicar en Arconte');
  });

  it.each(['not-better', 'not-reserved', 'not-finished', 'models-test', 'something-new'])(
    'shows nothing for %s',
    async (reason) => {
      open(result(detail({ canPublish: false, reason: reason as never })), GRANTS);
      await panelText();
      absent('Publicar en Arconte');
      expect(screen.queryByText(/en uso\.|Probá de nuevo|está eliminada/)).toBeNull();
    },
  );

  it('is as today with a server that does not say whether it can be published', async () => {
    open(result(detail()), GRANTS);
    await panelText();
    absent('Publicar en Arconte');
  });

  it('is offered on a phone, in a window that takes the whole screen', async () => {
    phone();
    open(result(), GRANTS);
    await click('Publicar en Arconte');
    await dialog();
    expect(screen.getByTestId('modal-shell-root').dataset.mobileSheet).toBe('true');
  });
});

describe('Laboratorio › Instrucciones: lo que está en uso (S68, S71, S72)', () => {
  it('puts the one in force first, with when and who, and «Las originales» after it', async () => {
    open(
      { 'GET /instructions': listOf(pesosInForce, other(), version({ inUse: true })) },
      GRANTS,
    );
    await screen.findByText('Moneda en pesos');
    const [first, originals, last] = await rows();
    expect(first.textContent).toContain('Moneda en pesos');
    expect(first.textContent).toContain('En uso');
    expect(first.textContent).toContain('Publicada el 30/12/2026 por Facundo Gayoso');
    expect(first.textContent).not.toContain('Tiene cambios sin publicar');
    // Compared with the originals.
    expect(first.textContent).toContain('Cambia «moneda»');
    expect(originals.textContent).toContain('Las originales');
    expect(originals.textContent).not.toContain('En uso');
    expect(originals.textContent).not.toContain('Publicada');
    // Compared with what is in force.
    expect(last.textContent).toContain('1 regla cambiada · 1 agregada');
    expect(screen.queryByText('Las de hoy')).toBeNull();
    // The one in force is not offered to be deleted, nor to go back to.
    expect(within(first).queryByRole('button', { name: /Acciones|Volver/ })).toBeNull();
    expect(within(last).getByRole('button', { name: /Acciones/ })).toBeTruthy();
    expect(within(last).queryByRole('button', { name: /Volver/ })).toBeNull();
  });

  it('says it was edited since it was published', async () => {
    open(
      {
        'GET /instructions': listOf(
          { ...pesosInForce, editedSince: true },
          version({ inUse: true, rules: EMPTY }),
        ),
      },
      GRANTS,
    );
    await screen.findByText('Tiene cambios sin publicar');
  });

  it.each([
    ['deleted or not listed', [other()]],
    ['there are no versions', []],
  ])('still says what is in force when the version is %s', async (_, versions) => {
    open({ 'GET /instructions': listOf(pesosInForce, ...versions) }, GRANTS);
    await screen.findByText('Moneda en pesos');
    const [first] = await rows();
    expect(first.textContent).toContain('Moneda en pesos');
    expect(first.textContent).toContain('En uso');
    expect(first.textContent).toContain('Publicada el 30/12/2026 por Facundo Gayoso');
    await click('Moneda en pesos');
    expect((await rules()).value).toBe(PESOS);
    expect((await rules()).readOnly).toBe(true);
    expect(screen.getByRole('heading', { level: 1, name: 'Moneda en pesos' })).toBeTruthy();
    expect(screen.getByText('En uso')).toBeTruthy();
  });

  it('keeps one row, «Las originales» in use, while nothing else was published', async () => {
    open({ 'GET /instructions': listOf(nothing, version()) }, GRANTS);
    await screen.findByText('Moneda en pesos');
    const [first, mine, ...rest] = await rows();
    expect(rest).toHaveLength(0);
    expect(first.textContent).toContain('Las originales');
    expect(first.textContent).toContain('En uso');
    expect(first.textContent).not.toContain('Publicada');
    expect(within(first).queryByRole('button', { name: /Volver/ })).toBeNull();
    expect(mine.textContent).not.toContain('En uso');
    await click('Las originales');
    expect((await rules()).value).toBe(ORIGINALS);
  });

  it('goes back to the originals after showing what changes', async () => {
    let current: LabCurrentInstructionsDto = pesosInForce;
    const { posts } = open(
      {
        'GET /instructions': () => listOf(current, version({ inUse: !current.originals }))(undefined as never),
        'POST /publications': () => {
          current = { ...nothing, publicationId: 'p2', since: '2026-12-31T15:00:00Z', publishedBy: 'Ana' };
          return { status: 201, body: current };
        },
      },
      GRANTS,
    );
    const back = await button('Volver a estas');
    back.focus();
    fireEvent.click(back);
    let confirm = await dialog();
    expect(confirm.getByRole('heading', { name: '¿Volver a las originales?' })).toBeTruthy();
    expect(confirm.getByText(/desde la próxima factura de Bravik/)).toBeTruthy();
    expect(screen.getByRole('dialog').querySelector('del')?.textContent).toContain('siempre');
    fireEvent.click(confirm.getByRole('button', { name: 'Cancelar' }));
    expect(document.activeElement).toBe(back);
    expect(posts()).toHaveLength(0);
    fireEvent.click(back);
    confirm = await dialog();
    fireEvent.click(confirm.getByRole('button', { name: 'Volver a estas' }));
    await screen.findByText('Arconte ya lee con las originales.');
    expect(posts().map((p) => [p.url, p.body])).toEqual([['/publications', { originals: true }]]);
    await screen.findByText('Publicada el 31/12/2026 por Ana');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('goes back to one published before, as it was published', async () => {
    const { posts } = open(
      {
        'GET /instructions': listOf(
          pesosInForce,
          version({ inUse: true }),
          other({ rules: ORIGINALS, published: published() }),
        ),
        'POST /publications': () => ({
          status: 201,
          body: { ...pesosInForce, name: 'Vacío publicado', instructionsId: 'v2' },
        }),
      },
      GRANTS,
    );
    await click('Volver a esta');
    const confirm = await dialog();
    expect(confirm.getByRole('heading', { name: '¿Volver a «Vacío publicado»?' })).toBeTruthy();
    expect(screen.getByRole('dialog').textContent).toContain('Un importe que no figura es null.');
    fireEvent.click(confirm.getByRole('button', { name: 'Volver a esta' }));
    await screen.findByText('«Vacío publicado» publicada. Arconte ya lee con estas instrucciones.');
    expect(posts().map((p) => p.body)).toEqual([{ publicationId: 'p0' }]);
  });

  it('shows inside the window why the server refuses to go back', async () => {
    open(
      {
        'GET /instructions': listOf(pesosInForce, version({ inUse: true })),
        'POST /publications': () => problem(403, 'FORBIDDEN', 'No tenés permiso para publicar instrucciones en Arconte'),
      },
      GRANTS,
    );
    await click('Volver a estas');
    fireEvent.click((await dialog()).getByRole('button', { name: 'Volver a estas' }));
    expect((await (await dialog()).findByRole('alert')).textContent).toMatch(/permiso/);
    expect(screen.queryByText(/ya lee con/)).toBeNull();
  });

  it('shows what is in force and since when, without going back, to who has no grant', async () => {
    open({ 'GET /instructions': listOf(pesosInForce, other({ published: published() })) }, ALL);
    await screen.findByText('Publicada el 30/12/2026 por Facundo Gayoso');
    absent(/^Volver/);
  });

  it('is as today with a server that knows nothing of publishing', async () => {
    open(
      {
        'GET /instructions': listOf({ rules: ORIGINALS }, { ...version(), inUse: undefined } as never),
      },
      GRANTS,
    );
    await screen.findByText('Moneda en pesos');
    const [first, mine] = await rows();
    expect(first.textContent).toContain('Las de hoy');
    expect(first.textContent).toContain('En uso');
    expect(screen.queryByText('Las originales')).toBeNull();
    expect(screen.queryByText(/Publicada el/)).toBeNull();
    absent(/^Volver/);
    expect(within(mine).getByRole('button', { name: /Acciones/ })).toBeTruthy();
    await click('Las de hoy');
    expect((await rules()).value).toBe(ORIGINALS);
  });

  it('offers it all on the cards of a phone', async () => {
    phone();
    open(
      { 'GET /instructions': listOf(pesosInForce, version({ inUse: true }), other({ published: published() })) },
      GRANTS,
    );
    const list = await screen.findByRole('list', { name: 'Instrucciones' });
    const [first, originals, last] = [...list.children] as HTMLElement[];
    expect(first.textContent).toContain('En uso');
    expect(first.textContent).toContain('Publicada el 30/12/2026 por Facundo Gayoso');
    expect(within(first).queryByRole('button', { name: /Acciones/ })).toBeNull();
    expect(within(originals).getByRole('button', { name: 'Volver a estas' })).toBeTruthy();
    expect(within(last).getByRole('button', { name: 'Volver a esta' })).toBeTruthy();
    expect(within(last).getByRole('button', { name: /Acciones/ })).toBeTruthy();
  });
});

describe('Laboratorio › Instrucciones: lo publicado antes (S73)', () => {
  const old = published({ publicationId: 'p7', name: 'Moneda vieja', rules: ORIGINALS });
  const gone = published({ publicationId: 'p6', name: 'Borrada' });
  const routes = (): Record<string, Route> => ({
    'GET /instructions': listWith(pesosInForce, [old, gone], version({ inUse: true }), other()),
  });

  it('lists each after the versions, with who published it and what changes, and nothing to open', async () => {
    open(routes(), GRANTS);
    await screen.findByText('Moneda vieja');
    const [, , mine, first, second, ...rest] = await rows();
    expect(rest).toHaveLength(0);
    expect(mine.textContent).toContain('Vacío en vez de 0,00');
    const cells = [...first.querySelectorAll('th, td')].map((c) => c.textContent);
    expect(cells).toEqual([
      'Moneda viejaPublicada el 29/12/2026 por Ana',
      // Against the one in force.
      'Cambia «moneda»',
      '—',
      '—',
      'Volver a esta',
    ]);
    expect(second.textContent).toContain('Borrada');
    expect(second.textContent).toContain('1 regla cambiada · 1 agregada');
    expect(within(first).queryByRole('button', { name: 'Moneda vieja' })).toBeNull();
    expect(within(first).queryByRole('button', { name: /Acciones/ })).toBeNull();
    expect(first.textContent).not.toContain('En uso');
  });

  it('goes back to it after showing what changes, by its publication', async () => {
    const { posts } = open(
      {
        'GET /instructions': listWith(pesosInForce, [old], version({ inUse: true })),
        'POST /publications': () => ({ status: 201, body: { ...pesosInForce, name: 'Moneda vieja' } }),
      },
      GRANTS,
    );
    await click('Volver a esta');
    const confirm = await dialog();
    expect(confirm.getByRole('heading', { name: '¿Volver a «Moneda vieja»?' })).toBeTruthy();
    expect(screen.getByRole('dialog').querySelector('ins')?.textContent).toContain('solo');
    expect(posts()).toHaveLength(0);
    fireEvent.click(confirm.getByRole('button', { name: 'Volver a esta' }));
    await screen.findByText('«Moneda vieja» publicada. Arconte ya lee con estas instrucciones.');
    expect(posts().map((p) => [p.url, p.body])).toEqual([['/publications', { publicationId: 'p7' }]]);
  });

  it('shows them without going back to who has no grant', async () => {
    open(routes(), ALL);
    await screen.findByText('Moneda vieja');
    absent(/^Volver/);
  });

  it('does not show them among the deleted versions', async () => {
    open(routes(), GRANTS);
    await screen.findByText('Moneda vieja');
    fireEvent.change(screen.getByRole('combobox', { name: 'Ver' }), { target: { value: 'deleted' } });
    await screen.findByRole('table', { name: 'Instrucciones eliminadas' });
    await waitFor(() => expect(screen.queryByText('Moneda vieja')).toBeNull());
  });

  it('is as before with a server that does not send them', async () => {
    open({ 'GET /instructions': listOf(pesosInForce, version({ inUse: true })) }, GRANTS);
    await screen.findByText('Moneda en pesos');
    expect(await rows()).toHaveLength(2);
    expect((await rows())[1].textContent).toContain('Las originales');
  });

  it('says the same on the cards of a phone', async () => {
    phone();
    open(routes(), GRANTS);
    const list = await screen.findByRole('list', { name: 'Instrucciones' });
    const card = [...list.children][3] as HTMLElement;
    expect(card.textContent).toContain('Moneda vieja');
    expect(card.textContent).toContain('Publicada el 29/12/2026 por Ana');
    expect(card.textContent).toContain('Cambia «moneda»');
    expect(card.textContent).not.toContain('—');
    expect(within(card).getByRole('button', { name: 'Volver a esta' })).toBeTruthy();
    expect(within(card).queryByRole('button', { name: 'Moneda vieja' })).toBeNull();
  });
});

describe('Laboratorio › Instrucciones: el editor con algo publicado (S71)', () => {
  const routes = (mine: LabInstructionsDto): Record<string, Route> => ({
    'GET /instructions': listOf(pesosInForce, mine),
    'GET /instructions/v1': () => ({ body: mine }),
  });

  it('says the version in force is in use, and «Volver a las de hoy» is what is in force', async () => {
    at('&vista=instrucciones&version=v1');
    open(routes(version({ inUse: true, rules: EMPTY })), GRANTS);
    await rules();
    expect(screen.getByText('En uso')).toBeTruthy();
    fireEvent.click(await button('Volver a las de hoy'));
    expect((await rules()).value).toBe(PESOS);
  });

  it('follows what is in force while it is read, name and text together', async () => {
    let current = nothing;
    at('&vista=instrucciones&version=hoy');
    open({ 'GET /instructions': () => ({ body: { current, versions: [] } }) }, GRANTS);
    expect((await rules()).value).toBe(ORIGINALS);
    current = pesosInForce;
    focusManager.setFocused(false);
    focusManager.setFocused(true);
    await screen.findByRole('heading', { level: 1, name: 'Moneda en pesos' });
    expect((await rules()).value).toBe(PESOS);
    focusManager.setFocused(undefined);
  });

  it('opens the originals, when not in force, to be read only', async () => {
    open(routes(version({ inUse: true })), GRANTS);
    await click('Las originales');
    expect((await rules()).value).toBe(ORIGINALS);
    expect((await rules()).readOnly).toBe(true);
    expect(screen.getByRole('heading', { level: 1, name: 'Las originales' })).toBeTruthy();
    expect(screen.queryByText('En uso')).toBeNull();
    absent('Guardar');
  });
});
