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
  type VantiosCoreLayerDto,
  type VantiosProfileContentDto,
  type VantiosProfileDto,
  type VantiosProfileVersionDto,
  type VantiosProfileVersionSummaryDto,
  type VantiosReviewDto,
} from '@vantegrate/api-types';
import { QueryClientProvider } from '@tanstack/react-query';
import { QueryTestWrapper, createTestQueryClient } from '@/core/lib/query/testUtils';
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

function coreLayersFor(modules: string[]): VantiosCoreLayerDto[] {
  const nucleoText = '# Núcleo de VantiOS\n\nSos VantiOS, el asistente de VantegrateOS.\n\n(Núcleo v2.0)';
  const layers: VantiosCoreLayerDto[] = [
    {
      key: 'nucleo',
      title: 'Núcleo VantiOS · versión 2.0',
      version: '2.0',
      description: 'Trato amable argentino, uso natural de herramientas, flujo opt-in de gráficos y reglas de seguridad.',
      content: nucleoText,
      tokensEstimate: Math.ceil(nucleoText.length / 4),
      locked: true,
    },
  ];
  if (modules.includes('arconte')) {
    const text = '# Base de la app: Arconte\n\nArconte procesa facturas y documentos de compra.';
    layers.push({
      key: 'arconte',
      title: 'Base de Arconte',
      description: 'Cómo trabaja VantiOS dentro de Arconte. Solo entra cuando la persona pregunta desde esa app.',
      content: text,
      tokensEstimate: Math.ceil(text.length / 4),
      locked: false,
    });
  }
  if (modules.includes('sellium-chat') || modules.includes('sellium-orders')) {
    const text = '# Base de la app: Sellium\n\nSellium reúne la consola de chat con clientes y pedidos.';
    layers.push({
      key: 'sellium',
      title: 'Base de Sellium',
      description: 'Cómo trabaja VantiOS dentro de Sellium. Solo entra cuando la persona pregunta desde esa app.',
      content: text,
      tokensEstimate: Math.ceil(text.length / 4),
      locked: false,
    });
  }
  return layers;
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
          nucleoVersion: '2.0',
          tenantName: 'Comercial Sur Austral',
          coreLayers: coreLayersFor(fake.modules),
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

describe('Instrucciones por cliente', () => {
  it('puts the draft status strip below the header, not on the title line, with who edits, when, and what is live', async () => {
    fake.draft = version(8, VantiosProfileStatus.Draft, content({ about: 'Nuevo texto' }));
    await renderPage();
    const title = screen.getByRole('heading', { level: 1, name: 'Instrucciones' });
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
    expect(tabs.map((t) => t.textContent)).toEqual(['Negocio', 'Reglas', 'Tono']);
    expect(tabs[0].getAttribute('aria-selected')).toBe('true');
    expect(screen.getByLabelText('Palabras propias')).toBeTruthy();
    expect(screen.getByText(/Una por línea: palabra = qué significa\. Por ejemplo: OC = orden de compra/)).toBeTruthy();
    expect(screen.queryByLabelText('Glosario')).toBeNull();
  });

  it('moves between tabs with the arrow keys', async () => {
    await renderPage();
    fireEvent.keyDown(screen.getByRole('tab', { name: 'Negocio' }), { key: 'ArrowRight' });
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

  it('shows in the tone tab the current tone, live instruction preview, and sends a change of tone', async () => {
    await renderPage();
    openTab('Tono');
    expect((screen.getByRole('radio', { name: /Cercano/ }) as HTMLInputElement).checked).toBe(true);
    expect(screen.getByText('Instrucción real que recibe el modelo')).toBeTruthy();
    expect(screen.getAllByText(/español rioplatense cálido y natural/).length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole('radio', { name: /Directo/ }));
    await waitFor(() => expect(lastPut().tone).toBe('directo'));
    expect(screen.getAllByText(/priorizá el dato concreto y el próximo paso/).length).toBeGreaterThan(0);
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

  it('shows what VantiOS already brings as read-only with immediate tokens and expandable prompt text', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });

    await renderPage();
    const block = screen.getByRole('heading', { name: 'Lo que ya trae VantiOS' }).closest('section') as HTMLElement;
    const list = within(block).getByRole('list', { name: 'Capas comunes de VantiOS' });
    const items = within(list).getAllByRole('listitem');
    expect(items).toHaveLength(3);
    expect(items[0].textContent).toContain('Núcleo VantiOS · versión 2.0');
    expect(within(items[0]).getByText('Bloqueado')).toBeTruthy();
    expect(within(list).getByText('Base de Arconte')).toBeTruthy();
    expect(within(list).getByText('Base de Sellium')).toBeTruthy();
    expect(within(list).getAllByText('Solo lectura')).toHaveLength(2);
    expect(within(items[0]).getByText(/~\d+ tokens/)).toBeTruthy();
    // nothing in the block can be edited, and full prompt text is accessible read-only on demand
    expect(within(block).queryAllByRole('textbox')).toHaveLength(0);
    expect(block.textContent).not.toMatch(/todavía no se muestra en Setup/);
    expect(block.textContent).not.toContain('Se mide al hacer una prueba');

    const toggleCore = within(items[0]).getByRole('button', { name: 'Ver texto completo' });
    expect(toggleCore.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(toggleCore);
    expect(toggleCore.getAttribute('aria-expanded')).toBe('true');
    expect(within(items[0]).getByText(/# Núcleo de VantiOS/)).toBeTruthy();

    fireEvent.click(within(items[0]).getByRole('button', { name: /Copiar texto de Núcleo VantiOS/ }));
    expect(writeText).toHaveBeenCalledWith(expect.stringContaining('# Núcleo de VantiOS'));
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
    expect(screen.getByRole('tab', { name: /Negocio.*Se pasa/ })).toBeTruthy();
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

  it('coming back to the page starts from the draft that was saved, not from the first read', async () => {
    const client = createTestQueryClient();
    const page = (
      <QueryClientProvider client={client}>
        <ToastProvider>
          <VantiosInstructionsPage debounceMs={10} />
        </ToastProvider>
      </QueryClientProvider>
    );
    const first = render(page);
    await screen.findByLabelText('Quiénes somos');
    fireEvent.change(about(), { target: { value: 'Mayorista de Rosario.' } });
    await waitFor(() => expect(hit('PUT', '/api/setup/vantios/draft')).toHaveLength(1));
    await within(strip()).findByText('Borrador v8 · sin publicar');
    first.unmount();
    render(page);
    expect(about().value).toBe('Mayorista de Rosario.');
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

  it('renders «Cómo se arma el prompt» without the «Probar» tab and updates live as the profile changes', async () => {
    await renderPage();

    expect(screen.queryByRole('tab', { name: 'Probar' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Probar borrador' })).toBeNull();

    const assembly = screen.getByRole('region', { name: 'Cómo se arma el prompt' });
    expect(within(assembly).getByText(/núcleo v2\.0/)).toBeTruthy();
    expect(within(assembly).getByText(/vista de/i)).toBeTruthy();
    expect(within(assembly).getByText('Benchmark')).toBeTruthy();
    expect(within(assembly).getByText(/Núcleo \+ perfil \+ base quedan en caché/)).toBeTruthy();

    const layers = within(assembly).getByRole('list', { name: 'Capas del prompt' });
    expect(within(layers).getAllByRole('listitem')).toHaveLength(4);
    expect(within(layers).getByText('Núcleo VantiOS')).toBeTruthy();
    expect(within(layers).getByText('Perfil del cliente')).toBeTruthy();
    expect(within(layers).getByText('Base de Arconte + reglas')).toBeTruthy();
    expect(within(layers).getByText('Contexto')).toBeTruthy();
    expect(within(layers).getByText('Bloqueado')).toBeTruthy();
    expect(within(layers).getAllByText('Caché')).toHaveLength(3);

    // Editing fields updates the live preview text sent to the model immediately
    fireEvent.change(about(), { target: { value: 'Mayorista patagónico de insumos médicos.' } });
    expect(within(layers).getByText(/Mayorista patagónico de insumos médicos\./)).toBeTruthy();

    openTab('Tono');
    fireEvent.click(screen.getByRole('radio', { name: /Formal/ }));
    expect(within(layers).getByText(/trato de usted, registro profesional y preciso/)).toBeTruthy();

    openTab('Reglas');
    fireEvent.click(await screen.findByRole('button', { name: 'Solo Arconte' }));
    fireEvent.change(screen.getByLabelText('Reglas solo para Arconte'), {
      target: { value: 'Validar siempre CAE antes de aprobar.' },
    });

    // Open base_app preview to verify addendum is injected, then switch to Sellium
    const baseItem = within(layers).getByText('Base de Arconte + reglas').closest('li') as HTMLElement;
    fireEvent.click(within(baseItem).getByRole('button', { name: /Ver texto enviado/ }));
    expect(within(layers).getByText(/Validar siempre CAE antes de aprobar\./)).toBeTruthy();

    const appSwitch = within(assembly).getByRole('group', { name: 'App para simular armado' });
    fireEvent.click(within(appSwitch).getByRole('button', { name: 'Sellium' }));
    expect(within(layers).getByText('Base de Sellium + reglas')).toBeTruthy();
    expect(within(layers).getByText(/Sellium reúne la consola de chat/)).toBeTruthy();
    expect(within(layers).queryByText(/Validar siempre CAE antes de aprobar\./)).toBeNull();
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
