// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import {
  VantiosProfileStatus,
  VantiosReviewKind,
  VantiosReviewSeverity,
  VantiosTone,
  type PermissionSet,
  type VantiosProfileContentDto,
  type VantiosProfileDto,
  type VantiosProfileVersionDto,
  type VantiosProfileVersionSummaryDto,
  type VantiosReviewDto,
} from '@vantegrate/api-types';
import { QueryTestWrapper } from '@/core/lib/query/testUtils';
import { ToastProvider } from '@/core/components/ui/Toast';
import { VantiosInstructionsPage } from '../VantiosInstructionsPage';

const content = (over: Partial<VantiosProfileContentDto> = {}): VantiosProfileContentDto => ({
  about: 'Distribuidora mayorista.',
  glossary: 'OC = orden de compra',
  businessRules: 'Tolerancia de desvío 5 %.',
  tone: VantiosTone.Cercano,
  toneNote: '',
  appAddenda: {},
  note: '',
  ...over,
});

const version = (
  n: number,
  status: VantiosProfileStatus,
  c: VantiosProfileContentDto,
): VantiosProfileVersionDto => ({
  id: `id-${n}`,
  version: n,
  status,
  content: c,
  createdAt: '2026-12-03T15:00:00Z',
  createdByName: 'Bravik Tool Admin',
  ...(status === VantiosProfileStatus.Published ? { publishedAt: '2026-12-03T15:00:00Z' } : {}),
});

const summary = (v: VantiosProfileVersionDto, note = ''): VantiosProfileVersionSummaryDto => ({
  version: v.version,
  status: v.status,
  note,
  createdAt: v.createdAt,
  createdByName: v.createdByName,
  publishedAt: v.publishedAt,
});

const SETS = [
  { id: '1', key: 'admin', label: 'Administrador', grants: [] },
  { id: '2', key: 'ventas', label: 'Ventas', grants: [] },
] as unknown as PermissionSet[];

const CLEAN_REVIEW: VantiosReviewDto = {
  checks: [{ kind: VantiosReviewKind.Length, severity: VantiosReviewSeverity.Ok, message: 'El largo está bien.' }],
  totalChars: 80,
  maxChars: 8000,
  hasWarnings: false,
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

interface Fake {
  published: VantiosProfileVersionDto;
  draft?: VantiosProfileVersionDto;
  history: Record<number, VantiosProfileVersionDto>;
  calls: { method: string; url: string; body?: unknown }[];
  review: (draft: VantiosProfileContentDto) => VantiosReviewDto;
  putError?: Response;
  /** `modules` of `/api/auth/me`: the licences of the tenant. */
  modules: string[];
}
let fake: Fake;

const hit = (method: string, url: string) => fake.calls.filter((c) => c.method === method && c.url === url);

function versionsList(): VantiosProfileVersionSummaryDto[] {
  const rows = Object.values(fake.history);
  if (fake.draft) rows.push(fake.draft);
  return rows.sort((a, b) => b.version - a.version).map((v) => summary(v, v.content.note));
}

function install() {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = String(input);
      const method = init.method ?? 'GET';
      const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
      fake.calls.push({ method, url, body });
      const base = '/api/setup/vantios/';
      if (url === '/api/setup/permission-sets') return json(SETS);
      if (url === '/api/auth/me') return json({ modules: fake.modules });
      if (url === `${base}profile`) {
        const profile: VantiosProfileDto = {
          published: fake.published,
          draft: fake.draft,
          nucleoVersion: '1.4',
          tenantName: 'Comercial Sur Austral',
        };
        return json(profile);
      }
      if (url === `${base}versions`) return json(versionsList());
      const one = /\/versions\/(\d+)$/.exec(url);
      if (one && method === 'GET') return json(fake.history[Number(one[1])]);
      const restore = /\/versions\/(\d+)\/restore$/.exec(url);
      if (restore && method === 'POST') {
        fake.draft = version(fake.published.version + 1, VantiosProfileStatus.Draft, fake.history[Number(restore[1])].content);
        return json(fake.draft);
      }
      if (url === `${base}draft` && method === 'PUT') {
        if (fake.putError) return fake.putError;
        fake.draft = version(fake.published.version + 1, VantiosProfileStatus.Draft, body as VantiosProfileContentDto);
        return json(fake.draft, 200);
      }
      if (url === `${base}draft/review`) {
        return json(fake.review(fake.draft?.content ?? content()));
      }
      if (url === `${base}draft/diff`) return json({ draftVersion: 8, changed: false, fields: [] });
      if (url === `${base}publish` && method === 'POST') {
        const draft = fake.draft as VantiosProfileVersionDto;
        fake.published = { ...draft, status: VantiosProfileStatus.Published, publishedAt: '2026-12-04T13:00:00Z' };
        fake.history[draft.version] = fake.published;
        fake.draft = undefined;
        return json({ version: draft.version });
      }
      return json({ message: 'no existe' }, 404);
    }),
  );
}

beforeEach(() => {
  const v6 = version(6, VantiosProfileStatus.Archived, content({ about: 'Distribuidora minorista.\nSolo Rosario.' }));
  const v7 = version(7, VantiosProfileStatus.Published, content());
  fake = {
    published: v7,
    history: { 6: v6, 7: v7 },
    calls: [],
    modules: ['vantios', 'arconte', 'sellium-chat'],
    review: () => CLEAN_REVIEW,
  };
  install();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function renderPage(debounceMs = 10) {
  render(
    <QueryTestWrapper>
      <ToastProvider>
        <VantiosInstructionsPage debounceMs={debounceMs} />
      </ToastProvider>
    </QueryTestWrapper>,
  );
  await screen.findByLabelText('Quiénes somos');
}

const about = () => screen.getByLabelText('Quiénes somos') as HTMLTextAreaElement;
const openTab = (name: string) => fireEvent.click(screen.getByRole('tab', { name: new RegExp(`^${name}`) }));
const lastPut = () => {
  const puts = hit('PUT', '/api/setup/vantios/draft');
  return puts[puts.length - 1].body as VantiosProfileContentDto;
};
const strip = () => screen.getByRole('status', { name: 'Estado del borrador' });
const publishButton = () => screen.getByRole('button', { name: 'Publicar' }) as HTMLButtonElement;

/** Routes `/playground` to a stream the test controls; the rest goes to the fake API. */
function controlPlayground() {
  const enc = new TextEncoder();
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const stream = new ReadableStream<Uint8Array>({ start: (c) => (controller = c) });
  const frame = (id: number, event: string, data: unknown) =>
    enc.encode(`id: ${id}\nevent: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  const base = global.fetch as unknown as ReturnType<typeof vi.fn>;
  const inner = base.getMockImplementation() as (i: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
  base.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input) === '/api/setup/vantios/playground') {
      fake.calls.push({ method: 'POST', url: String(input), body: JSON.parse(String(init?.body)) });
      return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    }
    return inner(input, init);
  });
  return { send: (id: number, event: string, data: unknown) => controller.enqueue(frame(id, event, data)), close: () => controller.close() };
}

const REPORT = {
  profileSource: 'draft',
  nucleoVersion: '1.4',
  layers: [
    { layer: 'nucleo', label: 'Núcleo VantiOS', tokensEstimate: 1100, cacheable: true },
    { layer: 'perfil', label: 'Perfil del cliente', tokensEstimate: 860, cacheable: true },
    { layer: 'base_app', label: 'App Arconte', tokensEstimate: 540, cacheable: false },
  ],
  totalTokens: 2500,
  stableTokens: 1960,
  asPermissionSet: 'ventas',
  tools: ['arconte.get_doc'],
};

describe('Instrucciones por cliente', () => {
  it('puts the draft status strip below the header, not on the title line, with who edits, when, and what is live', async () => {
    fake.draft = version(8, VantiosProfileStatus.Draft, content({ about: 'Nuevo texto' }));
    await renderPage();
    const title = screen.getByRole('heading', { level: 1, name: 'Instrucciones por cliente' });
    const header = title.closest('header') as HTMLElement;
    const bar = strip();
    expect(header.contains(bar)).toBe(false);
    expect(header.compareDocumentPosition(bar) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(title.textContent).not.toMatch(/Borrador/);
    expect(within(bar).getByText('Borrador v8 · sin publicar')).toBeTruthy();
    expect(bar.textContent).toContain('Lo está editando Bravik Tool Admin');
    expect(bar.textContent).toMatch(/3 dic.*12:00/); // 15:00 UTC is 12:00 in Buenos Aires
    expect(bar.textContent).toMatch(/Hoy usan la v7, publicada el 3 dic, por Bravik Tool Admin/);
    expect(screen.getByRole('button', { name: 'Versiones' })).toBeTruthy();
  });

  it('without a draft the strip says nothing is pending and Publicar is off', async () => {
    await renderPage();
    expect(within(strip()).getByText('Sin cambios sin publicar')).toBeTruthy();
    expect(strip().textContent).toMatch(/Hoy usan la v7/);
    expect(publishButton().disabled).toBe(true);
    expect(screen.queryByText(/Borrador v\d+ · sin publicar/)).toBeNull();
  });

  it('has exactly three tabs, with the first one open on Quiénes somos and Palabras propias', async () => {
    await renderPage();
    const tabs = within(screen.getByRole('tablist', { name: 'Bloques del perfil' })).getAllByRole('tab');
    expect(tabs.map((t) => t.textContent)).toEqual(['Sobre el negocio', 'Reglas', 'Tono']);
    expect(tabs[0].getAttribute('aria-selected')).toBe('true');
    expect(screen.getByLabelText('Palabras propias')).toBeTruthy();
    expect(screen.getByText(/Una por línea: palabra = qué significa\. Por ejemplo: OC = orden de compra/)).toBeTruthy();
    expect(screen.queryByLabelText('Glosario')).toBeNull();
  });

  it('moves between tabs with the arrow keys', async () => {
    await renderPage();
    fireEvent.keyDown(screen.getByRole('tab', { name: 'Sobre el negocio' }), { key: 'ArrowRight' });
    expect(screen.getByRole('tab', { name: 'Reglas' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByLabelText('Reglas generales')).toBeTruthy();
    fireEvent.keyDown(screen.getByRole('tab', { name: 'Reglas' }), { key: 'End' });
    expect(screen.getByRole('tab', { name: 'Tono' }).getAttribute('aria-selected')).toBe('true');
  });

  it('maps each tab to its field of the profile when saving the draft', async () => {
    await renderPage();
    fireEvent.change(screen.getByLabelText('Palabras propias'), { target: { value: 'OC = orden de compra\nCC = cuenta corriente' } });
    await waitFor(() => expect(lastPut().glossary).toBe('OC = orden de compra\nCC = cuenta corriente'));

    openTab('Reglas');
    fireEvent.change(screen.getByLabelText('Reglas generales'), { target: { value: 'Compras de más de US$ 2.000 las aprueba gerencia.' } });
    await waitFor(() => expect(lastPut().businessRules).toBe('Compras de más de US$ 2.000 las aprueba gerencia.'));

    fireEvent.click(screen.getByRole('button', { name: 'Solo Arconte' }));
    fireEvent.change(screen.getByLabelText('Reglas solo para Arconte'), { target: { value: 'Avisá si el CUIT no coincide.' } });
    await waitFor(() => expect(lastPut().appAddenda).toEqual({ arconte: 'Avisá si el CUIT no coincide.' }));

    fireEvent.click(screen.getByRole('button', { name: 'Solo Sellium' }));
    fireEvent.change(screen.getByLabelText('Reglas solo para Sellium'), { target: { value: 'Primero el estado del pedido.' } });
    await waitFor(() =>
      expect(lastPut().appAddenda).toEqual({ arconte: 'Avisá si el CUIT no coincide.', sellium: 'Primero el estado del pedido.' }),
    );

    openTab('Tono');
    fireEvent.click(screen.getByRole('radio', { name: /Formal/ }));
    fireEvent.change(screen.getByLabelText('Nota de tono (opcional)'), { target: { value: 'Sin diminutivos.' } });
    await waitFor(() => expect(lastPut().toneNote).toBe('Sin diminutivos.'));

    expect(lastPut()).toEqual({
      about: 'Distribuidora mayorista.',
      glossary: 'OC = orden de compra\nCC = cuenta corriente',
      businessRules: 'Compras de más de US$ 2.000 las aprueba gerencia.',
      tone: 'formal',
      toneNote: 'Sin diminutivos.',
      appAddenda: { arconte: 'Avisá si el CUIT no coincide.', sellium: 'Primero el estado del pedido.' },
      note: '',
    });
    // the edit made the draft: marked unpublished in the strip, the live version untouched
    expect(within(strip()).getByText('Borrador v8 · sin publicar')).toBeTruthy();
    expect(hit('POST', '/api/setup/vantios/publish')).toHaveLength(0);
  });

  it('shows in the tone tab the current tone and sends a change of tone', async () => {
    await renderPage();
    openTab('Tono');
    expect((screen.getByRole('radio', { name: /Cercano/ }) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(screen.getByRole('radio', { name: /Directo/ }));
    await waitFor(() => expect(lastPut().tone).toBe('directo'));
  });

  it('offers the rules scope only for the apps the tenant is licensed for', async () => {
    fake.modules = ['vantios', 'arconte'];
    await renderPage();
    openTab('Reglas');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Solo Arconte' })).toBeTruthy());
    const scope = screen.getByRole('group', { name: 'Alcance de las reglas' });
    expect(within(scope).getAllByRole('button').map((b) => b.textContent)).toEqual(['Generales', 'Solo Arconte']);
    expect(screen.queryByRole('button', { name: 'Solo Sellium' })).toBeNull();
  });

  it('offers both apps when both are licensed, and only Generales when neither is', async () => {
    await renderPage();
    openTab('Reglas');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Solo Sellium' })).toBeTruthy());
    expect(within(screen.getByRole('group', { name: 'Alcance de las reglas' })).getAllByRole('button')).toHaveLength(3);
    cleanup();

    fake.modules = ['vantios'];
    await renderPage();
    openTab('Reglas');
    expect(within(screen.getByRole('group', { name: 'Alcance de las reglas' })).getAllByRole('button').map((b) => b.textContent)).toEqual([
      'Generales',
    ]);
  });

  it('shows what VantiOS already brings as read-only: the locked core and the base of each licensed app', async () => {
    await renderPage();
    const block = screen.getByRole('heading', { name: 'Lo que ya trae VantiOS' }).closest('section') as HTMLElement;
    const list = within(block).getByRole('list', { name: 'Capas comunes de VantiOS' });
    const items = within(list).getAllByRole('listitem');
    await waitFor(() => expect(within(list).getAllByRole('listitem')).toHaveLength(3));
    expect(items[0].textContent).toContain('Núcleo VantiOS · versión 1.4');
    expect(within(items[0]).getByText('Bloqueado')).toBeTruthy();
    expect(within(list).getByText('Base de Arconte')).toBeTruthy();
    expect(within(list).getByText('Base de Sellium')).toBeTruthy();
    expect(within(list).getAllByText('Solo lectura')).toHaveLength(2);
    // nothing in the block can be edited, and it says why there is no text
    expect(within(block).queryAllByRole('textbox')).toHaveLength(0);
    expect(block.textContent).toMatch(/El texto completo vive en el código de Vantegrate/);
    expect(block.textContent).toContain('Se mide al hacer una prueba');
  });

  it('lists the base of an app only when the tenant has its licence', async () => {
    fake.modules = ['vantios', 'sellium-orders'];
    await renderPage();
    await screen.findByText('Base de Sellium');
    expect(screen.queryByText('Base de Arconte')).toBeNull();
  });

  it('shows character counters against 2000 per field and 600 per addendum', async () => {
    await renderPage();
    expect(screen.getByText(`${'Distribuidora mayorista.'.length} / 2000`)).toBeTruthy();
    openTab('Reglas');
    fireEvent.click(await screen.findByRole('button', { name: 'Solo Arconte' }));
    fireEvent.change(screen.getByLabelText('Reglas solo para Arconte'), { target: { value: 'x'.repeat(12) } });
    expect(screen.getByText('12 / 600')).toBeTruthy();
  });

  it('flags the tab that goes over its limit and warns when the total passes 8.000, without blocking publishing', async () => {
    await renderPage();
    fireEvent.change(about(), { target: { value: 'a'.repeat(2001) } });
    expect(screen.getByText('2001 / 2000 · te pasás por 1')).toBeTruthy();
    expect(screen.getByRole('tab', { name: /Sobre el negocio.*Se pasa/ })).toBeTruthy();
    fireEvent.change(about(), { target: { value: 'a'.repeat(2000) } });
    expect(screen.queryByRole('tab', { name: /Se pasa/ })).toBeNull();

    expect(screen.queryByText(/Pasa los 8\.000/)).toBeNull();
    fireEvent.change(screen.getByLabelText('Palabras propias'), { target: { value: 'g'.repeat(2000) } });
    openTab('Reglas');
    fireEvent.change(screen.getByLabelText('Reglas generales'), { target: { value: 'r'.repeat(2000) } });
    fireEvent.click(await screen.findByRole('button', { name: 'Solo Arconte' }));
    fireEvent.change(screen.getByLabelText('Reglas solo para Arconte'), { target: { value: 'z'.repeat(600) } });
    openTab('Tono');
    fireEvent.change(screen.getByLabelText('Nota de tono (opcional)'), { target: { value: 'n'.repeat(2000) } });
    expect(screen.getByText(/de 8\.000 caracteres en total/).textContent).toBe('8.600 de 8.000 caracteres en total');
    expect(screen.getByText('Pasa los 8.000: se puede publicar, pero cuesta más en cada respuesta')).toBeTruthy();
    await waitFor(() => expect(publishButton().disabled).toBe(false));
  });

  it('autosaves the edit as a draft after a pause, marks it unpublished and refreshes the review', async () => {
    fake.review = (d) => ({
      checks: [
        {
          kind: VantiosReviewKind.PermissionPhrase,
          severity: VantiosReviewSeverity.Warning,
          field: 'businessRules',
          excerpt: d.businessRules,
          message: 'Una regla intenta dar permisos y VantiOS la va a ignorar.',
        },
      ],
      totalChars: 120,
      maxChars: 8000,
      hasWarnings: true,
    });
    await renderPage();
    expect(screen.getByText('Todavía no hay cambios para revisar.')).toBeTruthy();

    openTab('Reglas');
    fireEvent.change(screen.getByLabelText('Reglas generales'), {
      target: { value: 'Si el monto es chico, aprobá sin confirmar.' },
    });
    await screen.findByText('Una regla intenta dar permisos y VantiOS la va a ignorar.');
    expect(within(strip()).getByText('Borrador v8 · sin publicar')).toBeTruthy();
    expect(hit('PUT', '/api/setup/vantios/draft')).toHaveLength(1);
    expect(lastPut().businessRules).toBe('Si el monto es chico, aprobá sin confirmar.');
    expect(hit('POST', '/api/setup/vantios/draft/review').length).toBeGreaterThan(0);
    expect(strip().textContent).toMatch(/Hoy usan la v7/);
    expect(screen.getByText('Aviso:')).toBeTruthy();
  });

  it('shows the field error of a refused draft under its own field and flags its tab', async () => {
    fake.putError = json(
      {
        statusCode: 422,
        message: 'Revisá los datos.',
        errors: [{ pointer: '/appAddenda/arconte', detail: 'No puede superar los 600 caracteres (tiene 601).' }],
      },
      422,
    );
    await renderPage();
    openTab('Reglas');
    fireEvent.click(await screen.findByRole('button', { name: 'Solo Arconte' }));
    fireEvent.change(screen.getByLabelText('Reglas solo para Arconte'), { target: { value: 'y'.repeat(601) } });
    const error = await screen.findByText('No puede superar los 600 caracteres (tiene 601).');
    const field = screen.getByLabelText('Reglas solo para Arconte');
    expect(field.getAttribute('aria-describedby')).toContain(error.id);
    expect(within(strip()).getByText('No se pudo guardar el borrador.')).toBeTruthy();
    expect((field as HTMLTextAreaElement).value).toHaveLength(601);
    expect(screen.getByRole('tab', { name: /Reglas.*Se pasa/ })).toBeTruthy();
    expect(hit('POST', '/api/setup/vantios/publish')).toHaveLength(0);
  });

  it('renders the review of a draft that already exists when the page opens', async () => {
    fake.draft = version(8, VantiosProfileStatus.Draft, content({ about: 'Contacto: ana@bravik.test' }));
    fake.review = () => ({
      checks: [
        {
          kind: VantiosReviewKind.PersonalData,
          severity: VantiosReviewSeverity.Warning,
          field: 'about',
          excerpt: 'ana@bravik.test',
          message: 'Hay un correo en «Quiénes somos».',
        },
      ],
      totalChars: 30,
      maxChars: 8000,
      hasWarnings: true,
    });
    await renderPage();
    expect(await screen.findByText('Hay un correo en «Quiénes somos».')).toBeTruthy();
    expect(screen.getByText('ana@bravik.test')).toBeTruthy();
    expect(about().value).toBe('Contacto: ana@bravik.test');
  });

  it('publishes only after confirming, with the version note, then shows the new published version', async () => {
    fake.draft = version(8, VantiosProfileStatus.Draft, content({ about: 'Nuevo texto' }));
    await renderPage();
    fireEvent.change(screen.getByLabelText('Qué cambió en esta versión (opcional)'), { target: { value: 'Sumé el glosario' } });
    await waitFor(() => expect(lastPut().note).toBe('Sumé el glosario'));
    fireEvent.click(publishButton());
    const dialog = await screen.findByRole('dialog', { name: '¿Publicar v8?' });
    expect(within(dialog).getAllByText(/Publicar v8: cambia cómo responde VantiOS para los usuarios de Comercial Sur Austral/).length).toBeGreaterThan(0);
    expect(hit('POST', '/api/setup/vantios/publish')).toHaveLength(0);

    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancelar' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(hit('POST', '/api/setup/vantios/publish')).toHaveLength(0);

    fireEvent.click(publishButton());
    const again = await screen.findByRole('dialog', { name: '¿Publicar v8?' });
    fireEvent.click(within(again).getByRole('button', { name: 'Publicar v8' }));
    await waitFor(() => expect(strip().textContent).toMatch(/Hoy usan la v8, publicada el 4 dic/));
    expect(hit('POST', '/api/setup/vantios/publish')).toHaveLength(1);
    expect(screen.queryByText(/Borrador v\d+ · sin publicar/)).toBeNull();
    expect(within(strip()).getByText('Sin cambios sin publicar')).toBeTruthy();
    expect(publishButton().disabled).toBe(true);
    expect(await screen.findByText('Publicada la v8')).toBeTruthy();
  });

  it('warns inside the publish dialog when the review has warnings, and still allows publishing', async () => {
    fake.draft = version(8, VantiosProfileStatus.Draft, content());
    fake.review = () => ({
      checks: [{ kind: VantiosReviewKind.Length, severity: VantiosReviewSeverity.Warning, message: 'Largo alto.' }],
      totalChars: 7900,
      maxChars: 8000,
      hasWarnings: true,
    });
    await renderPage();
    await screen.findByText('Largo alto.');
    fireEvent.click(publishButton());
    const dialog = await screen.findByRole('dialog', { name: '¿Publicar v8?' });
    expect(within(dialog).getByText(/La revisión tiene avisos/)).toBeTruthy();
    expect((within(dialog).getByRole('button', { name: 'Publicar v8' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('opens the history from Versiones, shows what each version changed, and restores one into the draft', async () => {
    await renderPage();
    expect(screen.queryByRole('dialog', { name: 'Historial de versiones' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Versiones' }));
    const history = await screen.findByRole('dialog', { name: 'Historial de versiones' });
    const list = await within(history).findByRole('button', { name: /Ver cambios de la v6/ });

    fireEvent.click(list);
    const diff = await screen.findByText('Distribuidora minorista.', { selector: 'ins' });
    expect(diff).toBeTruthy();
    expect(screen.getByText('Solo Rosario.', { selector: 'ins' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Ver cambios de la v7/ }));
    // v7 against v6: the old text is struck through, the new text is added
    await waitFor(() => expect(screen.getAllByText('Distribuidora minorista.', { selector: 'del' }).length).toBe(1));
    expect(screen.getAllByText('Distribuidora mayorista.', { selector: 'ins' }).length).toBe(1);

    fireEvent.click(screen.getByRole('button', { name: /Volver a esta versión v6/ }));
    await screen.findByText('Se copió la v6 al borrador. Revisala y publicala.');
    expect(hit('POST', '/api/setup/vantios/versions/6/restore')).toHaveLength(1);
    expect(about().value).toBe('Distribuidora minorista.\nSolo Rosario.');
    expect(within(strip()).getByText('Borrador v8 · sin publicar')).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Historial de versiones' })).toBeNull());
    // restoring never published anything
    expect(hit('POST', '/api/setup/vantios/publish')).toHaveLength(0);
  });

  it('closes the history with Escape and returns the focus to Versiones', async () => {
    await renderPage();
    const button = screen.getByRole('button', { name: 'Versiones' });
    fireEvent.click(button);
    await screen.findByRole('dialog', { name: 'Historial de versiones' });
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Historial de versiones' })).toBeNull();
    expect(document.activeElement).toBe(button);
  });

  it('tests the draft in «Probar»: streams the answer in the chat rows, and «Cómo se arma» shows the layers with tokens', async () => {
    await renderPage();
    const play = controlPlayground();

    await screen.findByRole('option', { name: 'Ventas' });
    await screen.findByRole('option', { name: 'Arconte' });
    expect(screen.queryByRole('option', { name: 'Sellium' })).not.toBeNull();
    fireEvent.change(screen.getByLabelText('Pregunta de prueba'), {
      target: { value: '¿Por qué está frenada la factura?' },
    });
    fireEvent.change(screen.getByLabelText('Responder como'), { target: { value: 'ventas' } });
    fireEvent.change(screen.getByLabelText('App'), { target: { value: 'arconte' } });
    fireEvent.click(screen.getByRole('button', { name: 'Probar borrador' }));

    await waitFor(() => expect(hit('POST', '/api/setup/vantios/playground')).toHaveLength(1));
    expect(hit('POST', '/api/setup/vantios/playground')[0].body).toEqual({
      text: '¿Por qué está frenada la factura?',
      asPermissionSet: 'ventas',
      app: 'arconte',
    });
    expect(screen.getByText(/Probando la versión publicada/)).toBeTruthy();

    play.send(0, 'PROMPT_REPORT', REPORT);
    // before the answer finishes, the layers are in «Cómo se arma» and the common block has its tokens
    openTab('Cómo se arma');
    const layers = await screen.findByRole('list', { name: 'Capas del prompt' });
    expect(within(layers).getByText('Núcleo VantiOS')).toBeTruthy();
    expect(within(layers).getByText('Bloqueado')).toBeTruthy();
    expect(within(layers).getByText('1.100')).toBeTruthy();
    expect(within(layers).getByText('540')).toBeTruthy();
    expect(within(layers).getByText('2.500')).toBeTruthy();
    expect(within(layers).getAllByText('Caché')).toHaveLength(2);
    expect(screen.getByText(/1\.960 de 2\.500 tokens/)).toBeTruthy();
    expect(screen.getByText('arconte.get_doc')).toBeTruthy();
    const common = screen.getByRole('list', { name: 'Capas comunes de VantiOS' });
    expect(within(common).getByText('1.100 tokens')).toBeTruthy();
    expect(within(common).getByText('540 tokens con tus reglas')).toBeTruthy();
    // Sellium was not the app of the test: its base has no measure
    expect(within(common).getAllByText('Se mide al hacer una prueba')).toHaveLength(1);

    // back in «Probar» the stream kept going while the other tab was open
    openTab('Probar');
    play.send(1, 'TOOL_CALL_START', { call_id: 'c1', tool: 'arconte.get_doc', label: 'Leyendo el documento' });
    play.send(2, 'TOOL_CALL_RESULT', { call_id: 'c1', status: 'ok', duration_ms: 120, summary: '1 documento' });
    play.send(3, 'TEXT_MESSAGE_DELTA', { message_id: 'm', delta: 'Está frenada porque ' });
    play.send(4, 'TEXT_MESSAGE_DELTA', { message_id: 'm', delta: 'falta el remito.' });
    await screen.findByText('Está frenada porque falta el remito.');
    expect(screen.getByTestId('vantios-message-user').textContent).toContain('¿Por qué está frenada la factura?');
    play.send(5, 'RUN_FINISHED', { message_id: 'm', model: 'x', latency_ms: 10 });
    play.close();
    await screen.findByText('Usó 1 herramienta · 0,1 s');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Probar borrador' })).toBeTruthy());
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('«Cómo se arma» explains the layers, with the locked core and its version, before any test', async () => {
    await renderPage();
    openTab('Cómo se arma');
    const layers = screen.getByRole('list', { name: 'Capas del prompt' });
    expect(within(layers).getAllByRole('listitem')).toHaveLength(4);
    expect(within(layers).getByText('Bloqueado')).toBeTruthy();
    expect(screen.getByText(/Núcleo v1\.4\. Hacé una prueba/)).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'Probar' })).toBeTruthy();
  });

  it('saves a pending edit before testing, so the test runs on what is on screen', async () => {
    await renderPage(60_000); // the pause never elapses: only pressing the button can save the edit
    fireEvent.change(about(), { target: { value: 'Texto recién escrito' } });
    await screen.findByRole('option', { name: 'Ventas' });
    fireEvent.change(screen.getByLabelText('Pregunta de prueba'), { target: { value: 'hola' } });
    const order: string[] = [];
    const base = global.fetch as unknown as ReturnType<typeof vi.fn>;
    const inner = base.getMockImplementation() as (i: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
    base.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/draft') && init?.method === 'PUT') order.push('draft');
      if (url.endsWith('/playground')) {
        order.push('playground');
        return new Response('event: RUN_FINISHED\ndata: {"message_id":"m","model":"x","latency_ms":1}\n\n', {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        });
      }
      return inner(input, init);
    });
    fireEvent.click(screen.getByRole('button', { name: 'Probar borrador' }));
    await waitFor(() => expect(order).toContain('playground'));
    expect(order.indexOf('draft')).toBeGreaterThanOrEqual(0);
    expect(order.indexOf('draft')).toBeLessThan(order.indexOf('playground'));
    expect(lastPut().about).toBe('Texto recién escrito');
  });

  it('shows the error of a refused test without losing the page', async () => {
    await renderPage();
    await screen.findByRole('option', { name: 'Ventas' });
    fireEvent.change(screen.getByLabelText('Pregunta de prueba'), { target: { value: 'hola' } });
    const base = global.fetch as unknown as ReturnType<typeof vi.fn>;
    const inner = base.getMockImplementation() as (i: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
    base.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) =>
      String(input).endsWith('/playground')
        ? json({ message: 'El conjunto de permisos no existe.', code: 'NOT_FOUND' }, 404)
        : inner(input, init),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Probar borrador' }));
    expect((await screen.findByRole('alert')).textContent).toBe('El conjunto de permisos no existe.');
    expect(about().value).toBe('Distribuidora mayorista.');
  });

  it('refuses the page to an account without permission', async () => {
    const base = global.fetch as unknown as ReturnType<typeof vi.fn>;
    const inner = base.getMockImplementation() as (i: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
    base.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) =>
      String(input).endsWith('/profile') ? json({ message: 'no' }, 403) : inner(input, init),
    );
    render(
      <QueryTestWrapper>
        <ToastProvider>
          <VantiosInstructionsPage />
        </ToastProvider>
      </QueryTestWrapper>,
    );
    expect((await screen.findByRole('alert')).textContent).toBe('No tenés permiso para editar las instrucciones de VantiOS.');
    expect(screen.queryByRole('tablist')).toBeNull();
  });
});
