import sellium from './states/sellium.mjs';
import arconte from './states/arconte.mjs';
import vantios from './states/vantios.mjs';
import company from './states/company.mjs';
import credentials from './states/credentials.mjs';
import groups from './states/groups.mjs';
import mail from './states/mail.mjs';
import permissionSets from './states/permissionSets.mjs';
import users from './states/users.mjs';
import account from './states/account.mjs';
import { withActivity, withChats } from './states/month.mjs';

// Extra states of a screen. The demo database has no VantiOS spend, so without them only the empty
// screens would be measured. The answers are changed inside the browser: nothing is written.
const USD = 1_000_000;
const cost = (usd) => ({ costMicroUsd: Math.round(usd * USD), costCents: Math.round(usd * 100) });

function withSpend(usage) {
  const month = usage.monthStart.slice(0, 8);
  const today = Number(usage.today.slice(8, 10));
  const byDay = Array.from({ length: today }, (_, i) => ({
    day: `${month}${String(i + 1).padStart(2, '0')}`,
    ...cost(19 / today),
  }));
  const users = [
    ['María Fernanda Rodríguez Etcheverry', 11.4],
    ['Juan Pérez', 7.6],
  ].map(([name, usd], i) => ({ userId: `sample-${i}`, name, tokens: 900_000, capCents: 1000, capPercent: Math.round(usd * 10), capReached: usd > 10, ...cost(usd) }));
  return {
    ...usage,
    monthToDateMicroUsd: 19 * USD,
    monthToDateCents: 1900,
    costPerConversation: { conversations: 212, costMicroUsd: 90_000 },
    percent: Math.round((1900 / usage.budgetCents) * 100),
    users,
    topUsers: users,
    byDay,
    byApp: [
      { app: 'arconte', label: 'Arconte', uses: 640, ...cost(11.4) },
      { app: 'sellium', label: 'Sellium', uses: 212, ...cost(5.6) },
      { label: 'Sin app', uses: 12, ...cost(2) },
    ],
    byModel: [
      { model: 'openai/gpt-6-luna', calls: 800, tokensIn: 41_000_000, tokensOut: 2_600_000, ...cost(17.1) },
      { model: 'google/gemini-2.5-flash-lite', calls: 64, tokensIn: 3_000_000, tokensOut: 200_000, ...cost(1.9) },
    ],
  };
}

/** A month near its caps, with every kind of spend and some uses whose cost nobody reported. */
function withCaps(body) {
  const cap = (capCents, onLimit) => ({ capCents, warnAtPercent: 80, onLimit });
  const spend = (kind, uses, usd, unknownCostUses = 0) => ({ kind, uses, unknownCostUses, costMicroUsd: Math.round(usd * 1e6) });
  const app = body.app;
  const day = Number(body.today.slice(8));
  return {
    ...body,
    costMicroUsd: app ? 17_400_000 : 41_300_000,
    companyCostMicroUsd: 41_300_000,
    uses: 640,
    unknownCostUses: 12,
    byDay: Array.from({ length: day }, (_, i) => ({ day: `${body.today.slice(0, 8)}${String(i + 1).padStart(2, '0')}`, costMicroUsd: Math.round(((app ? 17.4 : 41.3) * 1e6) / day) })),
    byKind: [spend('document_reading', 412, 9.1), spend('customer_assistant', 180, 6.2, 12), spend('chat_summary', 48, 2.1)],
    byApp: app
      ? []
      : [
          { app: 'arconte', uses: 412, unknownCostUses: 0, costMicroUsd: 21_000_000, cap: cap(2500, 'pause') },
          { app: 'sellium', uses: 180, unknownCostUses: 12, costMicroUsd: 14_300_000, cap: null },
          { app: 'vantios', uses: 48, unknownCostUses: 0, costMicroUsd: 6_000_000, cap: null },
        ],
    cap: app ? cap(2000, 'warn') : cap(5000, 'degrade'),
    generalCap: cap(5000, 'degrade'),
    canChange: true,
  };
}

const answers = { '/usage': withSpend, '/ai-usage': withCaps };
const nearCaps = [
  { name: 'cerca del tope', answers },
  { name: 'cambiar el tope', answers, act: (page) => page.locator('#caps').getByRole('button').first().click() },
];

const person = (displayName, i) => ({ id: `sample-${i}`, email: `persona${i}@bravik.example.test`, displayName, isActive: true, createdAt: '2026-01-01T00:00:00Z' });

/** Something waiting in every box of the summaries, with long texts. */
const summary = {
  '/usage': withSpend,
  '/ai-usage': withCaps,
  '/company': ({ legalName, taxId, supportEmail, website, ...company }) => ({ ...company, legalName: 'Distribuidora de Alimentos del Litoral S.R.L.', taxId: '30-71234567-1' }),
  '/users': (body) => ({ users: [...body.users, person('María Fernanda Rodríguez Etcheverry', 1), person('Juan Pérez', 2)] }),
  '/chat-folders': (body) => ({ ...body, unfiledCount: 6 }),
  '/documents': (body) => ({ ...body, summary: { ...body.summary, toReview: 5 } }),
  '/insights': (body) => ({ ...body, granularity: 'day', received: 48, read: 40, untouched: 29, series: Array.from({ length: 30 }, (_, i) => ({ key: `2026-12-${String(i + 1).padStart(2, '0')}`, total: (i * 7) % 5 })) }),
  '/panel': (body) => ({ ...body, chat: { ...body.chat, open: 22, needsHuman: 4 } }),
  '/chat-month': withChats,
  '/conversations/month': withActivity,
};
const withPending = [{ name: 'con pendientes', answers: summary }];

const own = (page) => page.getByRole('radio', { name: 'Uno propio' }).check();

/** Per route: `answers` maps the end of an API path to a change of its body; `act(page)` then clicks
 * its way to a detail page or a window. It must never save. */
export const STATES = {
  '/setup': withPending,
  '/setup/resumen': withPending,
  '/setup/aplicaciones': withPending,
  '/setup/sellium/modelo-ia': [{ name: 'modelo propio, con gasto', answers, act: own }],
  '/setup/arconte/modelo-ia': [{ name: 'modelo propio, con gasto', answers, act: own }],
  '/setup/administracion/vantios-consumo': nearCaps,
  '/setup/aplicaciones/consumo': nearCaps,
  '/setup/sellium/consumo': nearCaps,
  '/setup/arconte/consumo': nearCaps,
  ...users,
  ...account,
  ...company,
  ...vantios,
  ...arconte,
  ...sellium,
  ...permissionSets,
  ...groups,
  ...mail,
  ...credentials,
};
