import type { AiCapAction, AiCapDto, AiUsageDto, AiUsageKind } from '@vantegrate/api-types';
import { parseError } from './adminClient';
import { formatCount } from './conversationsFormat';
import { formatUsd } from './money';
import { MICRO_PER_CENT, microToCents, sharePercent } from './usageMath';

/** The applications that have their own spend and cap; `vantios` is what was used outside the others. */
export type AiApp = 'arconte' | 'sellium' | 'vantios';
export type AiScope = 'general' | AiApp;

export const AI_APP_NAMES: Record<AiApp, string> = { arconte: 'Arconte', sellium: 'Sellium', vantios: 'VantiOS' };
/** The licence each one needs (`modules` of `/me`). */
export const AI_APP_LICENCES: Record<AiApp, string> = {
  arconte: 'arconte',
  sellium: 'sellium-chat',
  vantios: 'vantios',
};
export const AI_APP_PAGES: Record<AiApp, string> = {
  arconte: '/setup/arconte/consumo',
  sellium: '/setup/sellium/consumo',
  vantios: '/setup/administracion/vantios-consumo',
};
export const COMPANY_USAGE_PAGE = '/setup/aplicaciones/consumo';
/** Any of these licences gives the company something to add up. */
export const hasAiLicence = (modules: readonly string[]) =>
  Object.values(AI_APP_LICENCES).some((licence) => modules.includes(licence));

// The api-types package has no runtime module: enum values are written as their wire strings.
export const WARN = 'warn' as AiCapAction;
export const DEGRADE = 'degrade' as AiCapAction;
export const PAUSE = 'pause' as AiCapAction;

export const AI_USAGE_KEY = ['setup', 'ai-usage'] as const;
export const aiUsageKey = (app?: AiApp) => [...AI_USAGE_KEY, app ?? 'company'] as const;

const BASE = '/api/setup/ai-usage';

export const aiUsage = {
  get: async (app?: AiApp): Promise<AiUsageDto> => {
    const res = await fetch(app ? `${BASE}?app=${app}` : BASE, { cache: 'no-store' });
    if (!res.ok) throw await parseError(res);
    return (await res.json()) as AiUsageDto;
  },
  putCap: async (scope: AiScope, cap: AiCapDto): Promise<void> => {
    const res = await fetch(`${BASE}/caps/${scope}`, {
      method: 'PUT',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(cap),
    });
    if (!res.ok) throw await parseError(res);
  },
  /** Back to no cap; the answer is an empty 204. */
  deleteCap: async (scope: AiScope): Promise<void> => {
    const res = await fetch(`${BASE}/caps/${scope}`, { method: 'DELETE', cache: 'no-store' });
    if (!res.ok) throw await parseError(res);
  },
};

export const unknownUses = (n: number) =>
  `${formatCount(n)} ${n === 1 ? 'uso sin costo informado' : 'usos sin costo informado'}`;

/** Nothing of what was used told what it cost: there is no figure, and it is not free. */
export const allUnknown = (spend: { costMicroUsd: number; uses: number; unknownCostUses: number }) =>
  spend.costMicroUsd === 0 && spend.unknownCostUses > 0 && spend.unknownCostUses >= spend.uses;

export function costText(spend: { costMicroUsd: number; uses: number; unknownCostUses: number }): string {
  if (allUnknown(spend)) return 'Sin costo informado';
  if (spend.costMicroUsd > 0 && microToCents(spend.costMicroUsd) === 0) return 'Menos de US$ 0,01';
  return formatUsd(microToCents(spend.costMicroUsd));
}

export const alertCents = (cap: Pick<AiCapDto, 'capCents' | 'warnAtPercent'>) =>
  Math.round((cap.capCents * cap.warnAtPercent) / 100);

/** Where the month stands against a cap. A cap of 0 allows nothing: it is reached, not absent. */
export function capState(costMicro: number, cap: AiCapDto) {
  const capMicro = cap.capCents * MICRO_PER_CENT;
  const reached = costMicro >= capMicro;
  const percent = cap.capCents === 0 ? 100 : sharePercent(costMicro, capMicro);
  return { capMicro, reached, percent, warned: reached || percent >= cap.warnAtPercent };
}

/**
 * What reaching a cap changes, in plain words; `null` when it only warns. `now` is what is happening,
 * `later` what will happen, `save` what saving does today.
 */
export function capStops(scope: AiScope, onLimit: AiCapAction, hasVantios: boolean) {
  if (onLimit === WARN) return null;
  if (scope === 'general') {
    // The general cap only acts on VantiOS.
    if (!hasVantios) return null;
    return onLimit === PAUSE
      ? { now: 'VantiOS está en pausa para todos', tail: '', later: 'VantiOS se va a pausar', save: 'VantiOS se pausa' }
      : {
          now: 'VantiOS responde con el modelo económico',
          tail: '',
          later: 'VantiOS va a responder con el modelo económico',
          save: 'VantiOS pasa al modelo económico',
        };
  }
  if (scope === 'arconte') {
    return {
      now: 'Arconte no lee documentos solo',
      tail: ': las facturas siguen entrando y se cargan a mano',
      later: 'Arconte deja de leer documentos solo',
      save: 'Arconte deja de leer documentos solo',
    };
  }
  if (scope === 'sellium') {
    return {
      now: 'El asistente no contesta los chats y pide una persona',
      tail: '',
      later: 'el asistente deja de contestar y pide una persona',
      save: 'el asistente deja de contestar y pide una persona',
    };
  }
  return {
    now: 'VantiOS está en pausa fuera de las demás aplicaciones, y la voz en todas',
    tail: '',
    later: 'VantiOS se pausa fuera de las demás aplicaciones, y la voz en todas',
    save: 'VantiOS se pausa fuera de las demás aplicaciones, y la voz en todas',
  };
}

const UNITS: Record<`${AiUsageKind}`, [label: string, one: string, many: string]> = {
  vantios: ['Consultas a VantiOS', 'consulta', 'consultas'],
  voice: ['Voz en VantiOS', 'nota de voz', 'notas de voz'],
  search: ['Búsquedas en la información cargada', 'búsqueda', 'búsquedas'],
  playground: ['Pruebas de instrucciones', 'prueba', 'pruebas'],
  document_reading: ['Lectura de facturas y documentos', 'lectura', 'lecturas'],
  model_comparison: ['Comparación de modelos', 'comparación', 'comparaciones'],
  customer_assistant: ['Asistente que contesta los chats', 'respuesta', 'respuestas'],
  chat_summary: ['Resúmenes de la consola', 'resumen', 'resúmenes'],
  assistant_test: ['Pruebas del asistente', 'prueba', 'pruebas'],
};

export function kindText(kind: AiUsageKind, uses: number, app: AiApp) {
  const [label, one, many] = UNITS[kind] ?? ['Otros usos', 'uso', 'usos'];
  return {
    label: kind === 'vantios' && app !== 'vantios' ? `${label} desde ${AI_APP_NAMES[app]}` : label,
    uses: `${formatCount(uses)} ${uses === 1 ? one : many}`,
  };
}
