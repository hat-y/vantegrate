import { vi } from 'vitest';
import type {
  VantiosConversationDetailDto,
  VantiosConversationListDto,
  VantiosConversationSummaryDto,
  VantiosConversationTurnDto,
} from '@vantegrate/api-types';
import { json } from './fixtures';

/** The conversation of artboard 05: Marcela's five turns (thumb down on 2, error on 5). */
export const CONV_ID = '0194f3b4-5c20-7d19-8a3e-2f6b91c0d4e7';
export const OTHER_ID = '0194f3b4-5c20-7d19-8a3e-2f6b91c0d4e8';

const NBSP = '\u00A0';

export function turn(n: number, extra: Partial<VantiosConversationTurnDto> = {}): VantiosConversationTurnDto {
  return {
    n,
    askedAt: `2026-12-10T19:4${n}:00.000Z`,
    questionMessageId: `q${n}`,
    question: `Pregunta ${n}`,
    context: { app: 'Arconte', tab: 'Facturas' },
    toolCalls: [],
    answerMessageId: `a${n}`,
    answer: `Respuesta ${n}`,
    partial: false,
    model: 'openai/gpt-6-luna',
    tokensIn: 3120,
    tokensOut: 214,
    ttftMs: 1100,
    totalMs: 3000,
    costMicroUsd: 419,
    ...extra,
  } as VantiosConversationTurnDto;
}

const call = (callId: string, tool: string, label: string, summary: string, extra = {}) => ({
  callId,
  tool,
  label,
  status: 'ok',
  durationMs: 520,
  summary,
  arguments: { period: '2026-11' },
  result: '<<<DATO_NO_CONFIABLE id=abc fuente="x">>>\n{"total":53}\n<<<FIN_DATO id=abc>>>',
  resultTruncated: false,
  ...extra,
});

export const TURNS: VantiosConversationTurnDto[] = [
  turn(1, {
    question: '¿Cómo cerró noviembre con las facturas?',
    answer: 'Noviembre cerró con **53 facturas**.',
    toolCalls: [call('tc1', 'arconte.insights', 'Calculando resumen', '53 facturas · 38 aprobadas')] as never,
    feedback: { messageId: 'a1', rating: 'up', updatedAt: '2026-12-10T19:43:00.000Z' } as never,
  }),
  turn(2, {
    question: '¿Cuántas facturas aprobadas tengo en noviembre?',
    answer: 'No encontré facturas aprobadas en noviembre.',
    toolCalls: [
      call('tc2', 'arconte.list_docs', 'Buscando documentos', '0 documentos', { arguments: { query: 'aprobadas' }, result: '{"total":0}' }),
    ] as never,
    feedback: {
      messageId: 'a2',
      rating: 'down',
      reason: 'wrong_data',
      comment: 'Tenía 38 aprobadas este mes',
      updatedAt: '2026-12-10T19:45:00.000Z',
    } as never,
  }),
  turn(3, {
    question: 'Confirmame el pedido PED-2041',
    answer: 'Listo: el pedido **PED-2041** quedó confirmado.',
    context: { app: 'Sellium', tab: 'Pedidos', record: 'PED-2041' },
    toolCalls: [
      call('tc3', 'sellium.orders', 'Buscando pedidos', '1 pedido', { arguments: { number: 'PED-2041' }, result: '{"total":1}' }),
      call('tc4', 'orders.confirm', 'Confirmar pedido', 'Propuso confirmar', {
        arguments: { id: 'x' },
        result: undefined,
        pendingActionId: 'p1',
      }),
    ] as never,
    pendingAction: {
      id: 'p1',
      tool: 'orders.confirm',
      title: '¿Confirmo el pedido PED-2041?',
      summary: 'Almacén Don Raúl · 312.400,00',
      status: 'confirmed',
      proposedAt: '2026-12-10T19:48:11.000Z',
      decidedAt: '2026-12-10T19:48:25.000Z',
      waitMs: 14_000,
      decidedBy: 'Marcela Ibáñez',
      payload: { id: 'x' },
    } as never,
  }),
  turn(4, { question: 'Hola, ¿qué hacés?', answer: 'Soy VantiOS.', totalMs: 1200 }),
  turn(5, {
    question: 'Haceme un cuadro del stock crítico por depósito',
    answer: 'Hay **14 productos** por debajo del mínimo.\n\n[interrumpido]',
    partial: true,
    totalMs: 30_000,
    errorCode: 'timeout',
    errorMessage: 'VantiOS tardó demasiado en responder. Probá de nuevo.',
    toolCalls: [
      call('tc5', 'sellium.products', 'Buscando productos', '14 productos', {
        arguments: { stock_below_min: true },
        result: '{"total":14}',
        resultTruncated: true,
        durationMs: 3400,
      }),
    ] as never,
  }),
];

export const DETAIL: VantiosConversationDetailDto = {
  id: CONV_ID,
  personId: 'u1',
  personName: 'Marcela Ibáñez',
  personRole: 'Administración y compras',
  title: 'Facturas de noviembre y pedido de Almacén Don Raúl',
  appSlug: 'arconte',
  createdAt: '2026-12-10T19:42:00.000Z',
  updatedAt: '2026-12-10T19:58:00.000Z',
  deletesAt: '2027-06-08T19:58:00.000Z',
  totals: {
    tokensIn: 15_600,
    tokensOut: 1_070,
    costMicroUsd: 2_095,
    totalMs: 38_200,
    errors: 1,
    feedbackUp: 1,
    feedbackDown: 1,
  },
  turns: TURNS,
} as VantiosConversationDetailDto;

export const EXPORT_TEXT = [
  'CONVERSACIÓN DE VANTIOS PARA ANALIZAR',
  `Conversación: ${CONV_ID}`,
  'Cliente (tenant): Bravik',
  'Persona: Marcela Ibáñez · Administración y compras',
].join('\n');

function row(id: string, extra: Partial<VantiosConversationSummaryDto> = {}): VantiosConversationSummaryDto {
  return {
    id,
    personId: 'u1',
    personName: 'Marcela Ibáñez',
    title: 'Facturas de noviembre y pedido de Almacén Don Raúl',
    appSlug: 'arconte',
    createdAt: '2026-12-10T19:42:00.000Z',
    updatedAt: '2026-12-10T19:58:00.000Z',
    turns: 5,
    toolCalls: 6,
    tokensIn: 15_600,
    tokensOut: 1_070,
    costMicroUsd: 2_095,
    avgLatencyMs: 7_640,
    errors: 1,
    feedbackUp: 1,
    feedbackDown: 1,
    ...extra,
  } as VantiosConversationSummaryDto;
}

export const LIST: VantiosConversationListDto = {
  items: [
    row(CONV_ID),
    row(OTHER_ID, {
      personId: 'u2',
      personName: 'Diego Salvatierra',
      title: 'Ventas de la semana por vendedor',
      appSlug: 'sellium',
      createdAt: '2026-12-11T14:05:00.000Z',
      turns: 4,
      toolCalls: 5,
      costMicroUsd: 1_300_000 / 100,
      avgLatencyMs: 3_400,
      errors: 0,
      feedbackUp: 0,
      feedbackDown: 0,
    }),
  ],
  totals: { conversations: 2, withErrors: 1, markedDown: 1, costMicroUsd: 15_095, avgLatencyMs: 5_520 },
  page: 1,
  pageSize: 25,
} as VantiosConversationListDto;

export type ConvApi = {
  list: () => Response;
  detail: (id: string) => Response;
  exportText: (id: string) => Response;
  people: () => Response;
  /** Every URL fetched, in order. */
  urls: string[];
};

/** What the stubbed BFF answers for the Conversaciones pages. Replace a field to change the answer. */
export function stubConversationsApi(): ConvApi {
  const api: ConvApi = {
    list: () => json(LIST),
    detail: (id) => (id === CONV_ID ? json(DETAIL) : json({ detail: 'no existe' }, 404)),
    exportText: () => new Response(EXPORT_TEXT, { status: 200, headers: { 'content-type': 'text/plain' } }),
    people: () =>
      json({
        users: [
          { id: 'u1', email: 'm@b.c', displayName: 'Marcela Ibáñez', isActive: true, createdAt: '2026-01-01T00:00:00Z' },
          { id: 'u2', email: 'd@b.c', displayName: 'Diego Salvatierra', isActive: true, createdAt: '2026-01-01T00:00:00Z' },
        ],
      }),
    urls: [],
  };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      api.urls.push(url);
      if (url.startsWith('/api/setup/vantios/conversations?') || url === '/api/setup/vantios/conversations') return api.list();
      const exported = /^\/api\/setup\/vantios\/conversations\/([^/]+)\/export$/.exec(url);
      if (exported) return api.exportText(exported[1]);
      const one = /^\/api\/setup\/vantios\/conversations\/([^/?]+)$/.exec(url);
      if (one) return api.detail(one[1]);
      if (url === '/api/setup/users') return api.people();
      return json({ message: 'no existe' }, 404);
    }),
  );
  return api;
}

export { NBSP };
