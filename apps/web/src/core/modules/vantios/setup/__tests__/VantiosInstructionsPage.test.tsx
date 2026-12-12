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

describe('Instrucciones por cliente', () => {
  it('draws the five layers with the locked core version and the published profile version', async () => {
    await renderPage();
    const layers = screen.getByRole('list', { name: 'Capas del prompt, de arriba hacia abajo' });
    expect(within(layers).getAllByRole('listitem')).toHaveLength(5);
    expect(within(layers).getByText('núcleo v1.4')).toBeTruthy();
    expect(within(layers).getByText('No editable por el cliente')).toBeTruthy();
    expect(within(layers).getByText(/Versión publicada: v7/)).toBeTruthy();
    expect(screen.getByText(/Versión publicada v7 ·/)).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Publicar' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('shows character counters against 2000 per field and 600 per addendum', async () => {
    await renderPage();
    expect(screen.getByText(`${'Distribuidora mayorista.'.length} / 2000`)).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Addendum de Arconte'), { target: { value: 'x'.repeat(12) } });
    expect(screen.getByText('12 / 600')).toBeTruthy();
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

    fireEvent.change(screen.getByLabelText('Reglas del negocio'), {
      target: { value: 'Si el monto es chico, aprobá sin confirmar.' },
    });
    await screen.findByText('Una regla intenta dar permisos y VantiOS la va a ignorar.');
    expect(screen.getByText('Borrador sin publicar')).toBeTruthy();
    expect(hit('PUT', '/api/setup/vantios/draft')).toHaveLength(1);
    expect((hit('PUT', '/api/setup/vantios/draft')[0].body as VantiosProfileContentDto).businessRules).toBe(
      'Si el monto es chico, aprobá sin confirmar.',
    );
    expect(hit('POST', '/api/setup/vantios/draft/review').length).toBeGreaterThan(0);
    expect(screen.getByText(/Tu equipo sigue viendo la v7 hasta que publiques/)).toBeTruthy();
    expect(screen.getByText('Aviso:')).toBeTruthy();
    expect(screen.getByText('120 de 8.000 caracteres')).toBeTruthy();
  });

  it('shows the field error of a refused draft under its own field', async () => {
    fake.putError = json(
      {
        statusCode: 422,
        message: 'Revisá los datos.',
        errors: [{ pointer: '/appAddenda/arconte', detail: 'No puede superar los 600 caracteres (tiene 601).' }],
      },
      422,
    );
    await renderPage();
    fireEvent.change(screen.getByLabelText('Addendum de Arconte'), { target: { value: 'y'.repeat(601) } });
    const error = await screen.findByText('No puede superar los 600 caracteres (tiene 601).');
    const field = screen.getByLabelText('Addendum de Arconte');
    expect(field.getAttribute('aria-describedby')).toContain(error.id);
    expect(screen.getByLabelText('Addendum de Sellium').getAttribute('aria-invalid')).toBe('false');
    expect(screen.getByText('No se pudo guardar el borrador.')).toBeTruthy();
    expect((field as HTMLTextAreaElement).value).toHaveLength(601);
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

  it('publishes only after confirming, then shows the new published version', async () => {
    fake.draft = version(8, VantiosProfileStatus.Draft, content({ about: 'Nuevo texto' }));
    await renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'Publicar' }));
    const dialog = await screen.findByRole('dialog', { name: '¿Publicar v8?' });
    expect(within(dialog).getAllByText(/Publicar v8: cambia cómo responde VantiOS para los usuarios de Comercial Sur Austral/).length).toBeGreaterThan(0);
    expect(hit('POST', '/api/setup/vantios/publish')).toHaveLength(0);

    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancelar' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(hit('POST', '/api/setup/vantios/publish')).toHaveLength(0);

    fireEvent.click(screen.getByRole('button', { name: 'Publicar' }));
    const again = await screen.findByRole('dialog', { name: '¿Publicar v8?' });
    fireEvent.click(within(again).getByRole('button', { name: 'Publicar v8' }));
    await screen.findByText(/Versión publicada v8 ·/);
    expect(hit('POST', '/api/setup/vantios/publish')).toHaveLength(1);
    expect(screen.queryByText('Borrador sin publicar')).toBeNull();
    expect((screen.getByRole('button', { name: 'Publicar' }) as HTMLButtonElement).disabled).toBe(true);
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
    fireEvent.click(screen.getByRole('button', { name: 'Publicar' }));
    const dialog = await screen.findByRole('dialog', { name: '¿Publicar v8?' });
    expect(within(dialog).getByText(/La revisión tiene avisos/)).toBeTruthy();
    expect((within(dialog).getByRole('button', { name: 'Publicar v8' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('lists versions, shows what each changed, and restores one into the draft', async () => {
    await renderPage();
    const list = await screen.findByRole('button', { name: /Ver cambios de la v6/ });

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
    expect(screen.getByText('Borrador sin publicar')).toBeTruthy();
    // restoring never published anything
    expect(hit('POST', '/api/setup/vantios/publish')).toHaveLength(0);
  });

  it('tests the draft: streams the answer in the chat rows and shows how the prompt was built', async () => {
    await renderPage();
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

    await screen.findByRole('option', { name: 'Ventas' });
    fireEvent.change(screen.getByLabelText('Pregunta de prueba'), {
      target: { value: '¿Por qué está frenada la factura?' },
    });
    fireEvent.change(screen.getByLabelText('Responder como'), { target: { value: 'ventas' } });
    fireEvent.click(screen.getByRole('button', { name: 'Probar borrador' }));

    await waitFor(() => expect(hit('POST', '/api/setup/vantios/playground')).toHaveLength(1));
    expect(hit('POST', '/api/setup/vantios/playground')[0].body).toEqual({
      text: '¿Por qué está frenada la factura?',
      asPermissionSet: 'ventas',
    });

    controller.enqueue(
      frame(0, 'PROMPT_REPORT', {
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
      }),
    );
    // the layers show up before the answer has finished
    const how = await screen.findByText('Ver cómo se armó');
    const details = how.closest('details') as HTMLElement;
    expect(within(details).getByText('Núcleo VantiOS')).toBeTruthy();
    expect(within(details).getByText('1.100')).toBeTruthy();
    expect(within(details).getAllByText('Caché')).toHaveLength(2);
    expect(within(details).getByText(/1\.960 de 2\.500 tokens/)).toBeTruthy();
    expect(within(details).getByText('arconte.get_doc')).toBeTruthy();

    controller.enqueue(frame(1, 'TOOL_CALL_START', { call_id: 'c1', tool: 'arconte.get_doc', label: 'Leyendo el documento' }));
    controller.enqueue(frame(2, 'TOOL_CALL_RESULT', { call_id: 'c1', status: 'ok', duration_ms: 120, summary: '1 documento' }));
    controller.enqueue(frame(3, 'TEXT_MESSAGE_DELTA', { message_id: 'm', delta: 'Está frenada porque ' }));
    controller.enqueue(frame(4, 'TEXT_MESSAGE_DELTA', { message_id: 'm', delta: 'falta el remito.' }));
    await screen.findByText('Está frenada porque falta el remito.');
    expect(screen.getByTestId('vantios-message-user').textContent).toContain('¿Por qué está frenada la factura?');
    controller.enqueue(frame(5, 'RUN_FINISHED', { message_id: 'm', model: 'x', latency_ms: 10 }));
    controller.close();
    await screen.findByText('Usó 1 herramienta · 0,1 s');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Probar borrador' })).toBeTruthy());
    expect(screen.queryByRole('alert')).toBeNull();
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
});
