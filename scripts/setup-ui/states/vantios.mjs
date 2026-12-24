// VantiOS: the states of its screens besides the plain one (see ../states.mjs).
import { withActivity } from './month.mjs';

const USD = 1_000_000;
const cost = (usd) => ({ costMicroUsd: usd * USD, costCents: usd * 100 });
const LONG = 'María Fernanda de los Ángeles Rodríguez Etcheverry';
const QUESTION = '¿Cuáles son los documentos de este mes que todavía esperan a que alguien los apruebe, ordenados por vencimiento?';

function withSpend(usage) {
  const person = (name, usd, i) => ({ userId: `sample-${i}`, name, tokens: 900_000, capReached: false, ...cost(usd) });
  return {
    ...usage,
    monthToDateMicroUsd: 19 * USD,
    monthToDateCents: 1900,
    users: [person(LONG, 11, 1), person('Juan Pérez', 8, 2)],
    byModel: [
      { model: 'openai/gpt-6-luna', calls: 800, tokensIn: 41_000_000, tokensOut: 2_600_000, ...cost(17) },
      { model: 'google/gemini-2.5-flash-lite', calls: 64, tokensIn: 3_000_000, tokensOut: 200_000, ...cost(2) },
    ],
  };
}

const sampleUser = (displayName, i) => ({
  id: `sample-${i + 1}`,
  displayName,
  email: `persona${i + 1}@bravik.example.test`,
  isActive: true,
});

const ID = 'sample-conversation';
const AT = '2026-12-10T19:42:00.000Z';
const row = (id, title, personName, extra = {}) => ({
  id,
  personId: 'sample-1',
  personName,
  title,
  appSlug: 'arconte',
  createdAt: AT,
  updatedAt: AT,
  turns: 5,
  toolCalls: 6,
  tokensIn: 15_600,
  tokensOut: 1_070,
  costMicroUsd: 2_095,
  avgLatencyMs: 12_640,
  errors: 0,
  feedbackUp: 0,
  feedbackDown: 0,
  ...extra,
});
const list = () => ({
  items: [
    row(ID, QUESTION, LONG, { errors: 1, feedbackDown: 1 }),
    row('sample-2', 'Ventas de la semana', 'Juan Pérez', { appSlug: 'sellium' }),
  ],
  totals: { conversations: 212, withErrors: 4, markedDown: 3, costMicroUsd: 15_095, avgLatencyMs: 5_520 },
  page: 1,
  pageSize: 25,
});

const DETAIL = {
  ...row(ID, QUESTION, LONG),
  totals: { tokensIn: 15_600, tokensOut: 1_070, costMicroUsd: 2_095, totalMs: 38_200, errors: 1, feedbackUp: 0, feedbackDown: 1 },
  turns: [
    {
      n: 1,
      askedAt: AT,
      questionMessageId: 'q1',
      question: QUESTION,
      context: { app: 'Arconte', tab: 'Facturas' },
      toolCalls: [
        {
          callId: 'c1',
          tool: 'arconte.insights',
          label: 'Calculando resumen',
          status: 'ok',
          durationMs: 520,
          summary: '53 documentos, 38 aprobados',
          arguments: { period: '2026-11' },
          result: '{"total":53}',
          resultTruncated: false,
        },
      ],
      answerMessageId: 'a1',
      answer: 'Hay **53 documentos** este mes.',
      partial: false,
      model: 'openai/gpt-6-luna',
      tokensIn: 3120,
      tokensOut: 214,
      ttftMs: 1100,
      totalMs: 30_000,
      costMicroUsd: 419,
      errorCode: 'timeout',
      errorMessage: 'VantiOS tardó demasiado en responder. Probá de nuevo.',
      feedback: { messageId: 'a1', rating: 'down', reason: 'wrong_data', comment: 'Faltan documentos', updatedAt: AT },
    },
  ],
};

const withList = { '/conversations': list };
const answered = (body) => (route) => route.fulfill({ json: body });

/** Opens the sample conversation. Its reads are answered here: the server never records an opening. */
async function detail(page) {
  await page.route(`**/api/setup/vantios/conversations/${ID}`, answered(DETAIL));
  await page.route(`**/api/setup/vantios/conversations/${ID}/export`, (route) =>
    route.fulfill({ contentType: 'text/plain', body: `CONVERSACIÓN DE VANTIOS PARA ANALIZAR\nPregunta: ${QUESTION}` }),
  );
  await page.getByRole('button', { name: QUESTION }).first().click();
  await page.getByRole('region', { name: 'Chat y lo que pasó por detrás' }).waitFor();
}

const version = (n, status) => ({ version: n, status, createdAt: AT, publishedAt: AT, createdByName: LONG, note: 'Se sumaron las siglas del depósito' });
const content = {
  about: 'Distribuidora de alimentos a almacenes, supermercados y restaurantes de la zona.',
  glossary: 'OC = orden de compra\nNC = nota de crédito',
  businessRules: 'Las compras grandes las aprueba gerencia.',
  tone: 'cercano',
  toneNote: '',
  appAddenda: {},
  note: '',
};

const tab = (name) => (page) => page.getByRole('tab', { name, exact: true }).click();

/** A draft waiting to be published; its review is answered here, so nothing is written. */
async function publishWindow(page) {
  await page.route('**/api/setup/vantios/profile', async (route) => {
    const body = await (await route.fetch()).json();
    await route.fulfill({ json: { ...body, draft: { ...version(8, 'draft'), content } } });
  });
  await page.route('**/api/setup/vantios/draft/review', answered({ checks: [], hasWarnings: false }));
  await page.reload();
  await page.getByRole('button', { name: 'Publicar', exact: true }).click();
  await page.getByRole('dialog', { name: '¿Publicar v8?' }).waitFor();
  // The routes outlive the navigation: the states after this one must not see the sample draft.
  await page.unroute('**/api/setup/vantios/profile');
}

export default {
  '/setup/administracion/vantios-resumen': [
    {
      name: 'con datos',
      answers: {
        '/usage': withSpend,
        '/users': () => ({ users: [LONG, 'Juan Pérez', 'Lucía Gómez'].map(sampleUser) }),
        '/conversations/month': withActivity,
        '/conversations': list,
        '/profile': (body) => ({ ...body, published: { ...version(7, 'published'), content } }),
      },
    },
  ],
  '/setup/administracion/vantios': [
    {
      name: 'preguntas largas',
      answers: {
        '/settings': (body) => ({
          ...body,
          enabled: true,
          suggestedQuestions: [
            { appSlug: 'arconte', text: QUESTION },
            { appSlug: 'sellium', text: '¿Cuánto vendimos este mes?' },
          ],
        }),
      },
    },
    {
      name: 'ventana apagar',
      answers: { '/settings': (body) => ({ ...body, enabled: true }) },
      act: async (page) => {
        await page.getByRole('switch', { name: 'VantiOS encendido' }).click();
        await page.getByRole('dialog', { name: '¿Desactivar VantiOS?' }).waitFor();
      },
    },
  ],
  '/setup/administracion/vantios-modelo': [
    { name: 'con gasto', answers: { '/usage': withSpend } },
    {
      name: 'comparando',
      answers: { '/usage': withSpend },
      act: async (page) => {
        await page.getByRole('button', { name: 'Comparar el costo con otro modelo' }).click();
        await page.getByLabel('Modelo a comparar').selectOption({ index: 1 });
      },
    },
  ],
  '/setup/administracion/vantios-instrucciones': [
    { name: 'reglas', act: tab('Reglas') },
    { name: 'tono', act: tab('Tono') },
    {
      name: 'ventana versiones',
      answers: { '/versions': () => [version(7, 'published'), version(6, 'archived')] },
      act: async (page) => {
        await page.getByRole('button', { name: 'Versiones', exact: true }).click();
        await page.getByRole('dialog', { name: 'Historial de versiones' }).waitFor();
      },
    },
    { name: 'ventana publicar', act: publishWindow },
  ],
  '/setup/administracion/vantios-conversaciones': [
    { name: 'con datos', answers: withList },
    { name: 'detalle', answers: withList, act: detail },
    {
      name: 'ventana texto',
      answers: withList,
      act: async (page) => {
        await detail(page);
        await page.getByRole('button', { name: 'Ver texto', exact: true }).click();
        await page.getByRole('dialog', { name: 'Texto para analizar' }).waitFor();
      },
    },
  ],
};
