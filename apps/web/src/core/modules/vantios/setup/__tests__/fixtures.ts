import { vi } from 'vitest';
import {
  VantiosLimitAction,
  type AiCapDto,
  type AiUsageDto,
  type VantiosModelCatalogDto,
  type VantiosModelsSettingsDto,
  type VantiosSettingsDto,
  type VantiosUsageDto,
} from '@vantegrate/api-types';

/** Shared API fixtures of the Setup › VantiOS page tests. */
export const SETTINGS: VantiosSettingsDto = {
  enabled: true,
  displayName: 'VantiOS',
  suggestedQuestions: [
    { appSlug: 'arconte', text: '¿Qué documentos tienen alertas hoy?' },
    { appSlug: 'sellium', text: '¿Cuántos pedidos quedaron sin despachar?' },
  ],
  lightModel: 'google/gemini-2.5-flash-lite',
  standardModel: 'openai/gpt-6-luna',
  deepModel: 'google/gemini-2.5-pro',
  monthlyBudgetCents: 15000,
  warnAtPercent: 80,
  onLimit: VantiosLimitAction.Degrade,
  retentionDays: 90,
  allowAttachments: true,
  maxAttachmentMb: 20,
  allowVoice: true,
  maxVoiceSeconds: 90,
  allowUserHistoryDelete: true,
  redactPii: true,
};

/** The two models of Setup › VantiOS › Modelos (grant `tool.vantios-models:execute`, S26): deep is never exposed. */
export const MODELS_SETTINGS: VantiosModelsSettingsDto = {
  standardModel: 'openai/gpt-6-luna',
  lightModel: 'google/gemini-2.5-flash-lite',
};

const MICRO = 1_000_000;
/** Spend of days 1 to 13 of December 2026 (Buenos Aires), in micro-USD: they add up to 41,20. */
const DAILY = [3.4, 4.1, 3.8, 3.6, 0.9, 0.7, 4.3, 1.4, 4.7, 6.0, 6.1, 1.1, 1.1];

const person = (userId: string, name: string, costMicroUsd: number, tokens: number) => ({
  userId,
  name,
  tokens,
  costMicroUsd,
  costCents: Math.round(costMicroUsd / 10_000),
  unknownCostUses: 0,
  capReached: false,
});
const model = (m: string, calls: number, tokensIn: number, tokensOut: number, costMicroUsd: number) => ({
  model: m,
  calls,
  tokensIn,
  tokensOut,
  costMicroUsd,
  costCents: Math.round(costMicroUsd / 10_000),
  unknownCostUses: 0,
});

/** December 2026, today is Sunday the 13th: US$ 41,20 of a US$ 150,00 budget. */
export const USAGE: VantiosUsageDto = {
  monthToDateMicroUsd: 41_200_000,
  monthToDateCents: 4120,
  budgetCents: 15000,
  percent: 27,
  warnAtPercent: 80,
  overWarning: false,
  topUsers: [],
  users: [
    person('u1', 'Julián Benítez', 21_600_000, 2_000_000),
    person('u2', 'Camila Ferreyra', 12_400_000, 1_500_000),
    person('u3', 'Martín Acosta', 7_200_000, 900_000),
  ],
  bySource: [
    { source: 'chat_web', tokens: 1, costMicroUsd: 1, costCents: 1850 },
    { source: 'playground', tokens: 1, costMicroUsd: 1, costCents: 480 },
  ],
  monthStart: '2026-12-01',
  today: '2026-12-13',
  daysInMonth: 31,
  byDay: DAILY.map((usd, i) => ({
    day: `2026-12-${String(i + 1).padStart(2, '0')}`,
    costMicroUsd: Math.round(usd * MICRO),
    costCents: Math.round(usd * 100),
  })),
  byModel: [
    model('openai/gpt-6-luna', 14_200, 168_000_000, 14_600_000, 24_100_000),
    model('google/gemini-2.5-pro', 410, 5_200_000, 480_000, 11_300_000),
    model('google/gemini-2.5-flash-lite', 21_400, 31_000_000, 6_750_000, 5_800_000),
  ],
  byApp: [
    { app: 'arconte', label: 'Arconte', costMicroUsd: 24_700_000, costCents: 2470, uses: 21_000 },
    { app: 'sellium', label: 'Sellium', costMicroUsd: 15_600_000, costCents: 1560, uses: 13_200 },
    { app: undefined, label: 'Sin app', costMicroUsd: 900_000, costCents: 90, uses: 1_000 },
  ],
};

/** The month before anyone used VantiOS. */
export const EMPTY_USAGE: VantiosUsageDto = {
  ...USAGE,
  monthToDateMicroUsd: 0,
  monthToDateCents: 0,
  percent: 0,
  users: [],
  byDay: [],
  byModel: [],
  byApp: [],
  bySource: [],
};

type Kind = AiUsageDto['byKind'][number]['kind'];
export const cap = (capCents: number, onLimit: string, warnAtPercent = 80): AiCapDto => ({
  capCents,
  warnAtPercent,
  onLimit: onLimit as AiCapDto['onLimit'],
});
export const kind = (k: string, uses: number, costMicroUsd: number, unknownCostUses = 0) => ({
  kind: k as Kind,
  uses,
  unknownCostUses,
  costMicroUsd,
});

/** The company's month: the same days and money as `USAGE`, under a general cap of US$ 150,00. */
export const AI_COMPANY: AiUsageDto = {
  monthStart: '2026-12-01',
  today: '2026-12-13',
  daysInMonth: 31,
  costMicroUsd: 41_200_000,
  uses: 35_200,
  unknownCostUses: 12,
  byDay: USAGE.byDay.map(({ day, costMicroUsd }) => ({ day, costMicroUsd })),
  byKind: [kind('document_reading', 21_000, 24_700_000), kind('customer_assistant', 13_200, 15_600_000)],
  byApp: [
    { app: 'arconte', uses: 21_000, unknownCostUses: 0, costMicroUsd: 24_700_000, cap: cap(5000, 'warn') },
    { app: 'sellium', uses: 13_200, unknownCostUses: 0, costMicroUsd: 15_600_000 },
    { app: 'vantios', uses: 1_000, unknownCostUses: 12, costMicroUsd: 900_000 },
  ],
  cap: cap(15000, 'degrade'),
  generalCap: cap(15000, 'degrade'),
  companyCostMicroUsd: 41_200_000,
  canChange: true,
};

/** One application's month, under the same general cap and with no cap of its own. */
export const aiApp = (app: string, over: Partial<AiUsageDto> = {}): AiUsageDto => ({
  ...AI_COMPANY,
  app,
  costMicroUsd: 10_300_000,
  uses: 374,
  unknownCostUses: 0,
  byKind: [kind('document_reading', 343, 9_100_000), kind('vantios', 31, 1_200_000)],
  byApp: [],
  cap: undefined,
  ...over,
});

const price = (id: string, name: string, input: number, output: number, contextLength?: number) => ({
  id,
  name,
  contextLength,
  inputMicroUsdPerMtok: input,
  outputMicroUsdPerMtok: output,
  inputPriceDisplay: `US$ ${(input / MICRO).toFixed(2).replace('.', ',')}`,
  outputPriceDisplay: `US$ ${(output / MICRO).toFixed(2).replace('.', ',')}`,
});

export const MODELS: VantiosModelCatalogDto = {
  source: 'openrouter' as VantiosModelCatalogDto['source'],
  fetchedAt: new Date().toISOString(),
  models: [
    price('google/gemini-2.5-flash-lite', 'Google: Gemini 2.5 Flash Lite', 100_000, 400_000, 1_048_576),
    price('openai/gpt-6-luna', 'OpenAI: GPT-6 Luna', 100_000, 500_000, 400_000),
    price('google/gemini-2.5-flash', 'Google: Gemini 2.5 Flash', 300_000, 2_500_000, 1_048_576),
    price('google/gemini-2.5-pro', 'Google: Gemini 2.5 Pro', 1_250_000, 10_000_000, 1_048_576),
    price('vendor/free-model', 'Vendor: Free', 0, 0),
  ],
};

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

/** What the stubbed Setup BFF answers and what it was sent. Replace a field to change the answer. */
export type Api = {
  settings: VantiosSettingsDto;
  usage: VantiosUsageDto;
  modelsReply: () => Response;
  putReply: (body: VantiosSettingsDto) => Response | Promise<Response>;
  puts: VantiosSettingsDto[];
  /** `GET /models-settings`: the answer (403 when the account lacks the models grant). */
  modelsSettingsReply: () => Response;
  modelsPutReply: (body: VantiosModelsSettingsDto) => Response | Promise<Response>;
  /** Bodies of `PUT /models-settings`. */
  modelsPuts: VantiosModelsSettingsDto[];
  /** Licences of `/api/auth/me`. */
  modules: string[];
  /** `GET /apps/{app}/models`. */
  appModelsReply: (app: string) => Response;
  /** `GET /api/setup/ai-usage`: the company's month and each application's (`?app=`). */
  ai: AiUsageDto;
  aiApps: Record<string, AiUsageDto>;
  /** Status of every `GET /api/setup/ai-usage` when it is not 200. */
  aiStatus: number;
  /** Cap writes, in order; `capReply` answers them (a success also changes what the GETs say). */
  capWrites: { method: string; scope: string; body?: AiCapDto }[];
  capReply: () => Response | undefined;
  /** Every URL fetched, in order. */
  urls: string[];
};

export function stubVantiosApi(): Api {
  const api: Api = {
    settings: SETTINGS,
    usage: USAGE,
    modelsReply: () => json(MODELS),
    putReply: (body) => json(body),
    puts: [],
    modelsSettingsReply: () => json(MODELS_SETTINGS),
    modelsPutReply: (body) => json(body),
    modelsPuts: [],
    modules: ['vantios', 'arconte', 'sellium-chat'],
    appModelsReply: (app) =>
      json({
        app,
        custom: app === 'arconte',
        ...MODELS_SETTINGS,
        tenantStandardModel: MODELS_SETTINGS.standardModel,
        tenantLightModel: MODELS_SETTINGS.lightModel,
      }),
    ai: AI_COMPANY,
    aiApps: { arconte: aiApp('arconte'), sellium: aiApp('sellium'), vantios: aiApp('vantios') },
    aiStatus: 200,
    capWrites: [],
    capReply: () => undefined,
    urls: [],
  };
  const applyCap = (scope: string, value?: AiCapDto) => {
    if (scope === 'general') {
      api.ai = { ...api.ai, cap: value, generalCap: value };
      for (const app of Object.keys(api.aiApps)) api.aiApps[app] = { ...api.aiApps[app], generalCap: value };
    } else {
      api.ai = { ...api.ai, byApp: api.ai.byApp.map((a) => (a.app === scope ? { ...a, cap: value } : a)) };
      api.aiApps[scope] = { ...api.aiApps[scope], cap: value };
    }
  };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      api.urls.push(url);
      const write = /^\/api\/setup\/ai-usage\/caps\/(\w+)$/.exec(url);
      if (write) {
        const method = init?.method ?? 'GET';
        const body = init?.body ? (JSON.parse(String(init.body)) as AiCapDto) : undefined;
        api.capWrites.push({ method, scope: write[1], body });
        const refused = api.capReply();
        if (refused) return refused;
        applyCap(write[1], body);
        return body ? json(body) : new Response(null, { status: 204 });
      }
      const usage = /^\/api\/setup\/ai-usage(?:\?app=(\w+))?$/.exec(url);
      if (usage) {
        if (api.aiStatus !== 200) return json({ message: 'no', code: 'X' }, api.aiStatus);
        return json(usage[1] ? api.aiApps[usage[1]] : api.ai);
      }
      if (url === '/api/setup/vantios/settings' && init?.method === 'PUT') {
        const body = JSON.parse(String(init.body)) as VantiosSettingsDto;
        api.puts.push(body);
        return api.putReply(body);
      }
      if (url === '/api/setup/vantios/models-settings' && init?.method === 'PUT') {
        const body = JSON.parse(String(init.body)) as VantiosModelsSettingsDto;
        api.modelsPuts.push(body);
        return api.modelsPutReply(body);
      }
      if (url === '/api/setup/vantios/models-settings') return api.modelsSettingsReply();
      if (url === '/api/setup/vantios/settings') return json(api.settings);
      if (url === '/api/setup/vantios/models') return api.modelsReply();
      if (url === '/api/setup/vantios/usage') return json(api.usage);
      if (url === '/api/auth/me') return json({ modules: api.modules });
      const app = /^\/api\/setup\/vantios\/apps\/(\w+)\/models$/.exec(url);
      if (app) return api.appModelsReply(app[1]);
      return json({ message: 'no existe' }, 404);
    }),
  );
  return api;
}
