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

const answers = { '/usage': withSpend };

/** Per route: `answers` maps the end of an API path to a change of its body; `choose` picks a radio. */
export const STATES = {
  '/setup/sellium/modelo-ia': [{ name: 'modelo propio, con gasto', answers, choose: 'Uno propio' }],
  '/setup/arconte/modelo-ia': [{ name: 'modelo propio, con gasto', answers, choose: 'Uno propio' }],
  '/setup/administracion/vantios-consumo': [{ name: 'con gasto', answers }],
};
