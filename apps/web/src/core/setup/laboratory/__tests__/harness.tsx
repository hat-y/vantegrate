import React from 'react';
import { vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { LabTryArcontePage } from '../LabTryArcontePage';

export const PATH = '/setup/laboratorio/agentes';
export const USED = 'google/gemini-3.1-flash-lite';
export const OPENAI = 'openai/gpt-mini';
export const QWEN = 'qwen/qwen-vl';
export const ENTER = 'tool.agent-lab:execute';
export const RUN = 'tool.agent-lab-run:execute';
export const SETTINGS = 'tool.agent-lab-settings:execute';
export const ALL = [ENTER, RUN, SETTINGS];

const price = (input: string, output: string) => ({ inputPriceDisplay: input, outputPriceDisplay: output });
export const CATALOG = {
  source: 'openrouter',
  fetchedAt: '2026-12-26T00:00:00Z',
  models: [
    { id: USED, name: 'Gemini Lite', ...price('US$ 0,10', 'US$ 0,40') },
    { id: OPENAI, name: 'GPT Mini', ...price('US$ 0,20', 'US$ 0,80') },
    { id: QWEN, name: 'Qwén Visión', ...price('US$ 0,30', 'US$ 0,90') },
  ],
};

export const me = (permissions: string[]) => ({ body: { user: { permissions, role_key: 'x' } } });

export type Sent = { method: string; url: string; body?: Record<string, unknown> };
export type Reply = { status?: number; body: unknown };
export type Route = (sent: Sent) => Reply | Promise<Reply>;

export const at = (query: string) => window.history.replaceState(null, '', `${PATH}?agente=arconte-reading${query}`);

/** The page over a network where only `routes` and these answer; a route that throws is a cut connection. */
export function open(routes: Record<string, Route> = {}, permissions: string[] = ALL, page = <LabTryArcontePage />) {
  const sent: Sent[] = [];
  const all: Record<string, Route> = {
    'GET /api/auth/me': () => me(permissions),
    'GET /agents': () => ({ body: [{ key: 'arconte-reading', models: [{ model: USED }] }] }),
    'GET /models': () => ({ body: CATALOG }),
    'GET /cases': () => ({ body: { cases: [], improveInvoices: 0, reservedInvoices: 0, reading: 0, toReview: 0 } }),
    'GET /cases/reviews': () => ({ body: { reviews: [], reading: 0, toReview: 0 } }),
    'GET /tests': () => ({ body: { tests: [] } }),
    'GET /settings': () => ({
      body: {
        settings: { monthlyCapCents: 4000, warnAtPercent: 80, maxTestCents: 500, marginPoints: 10 },
        credentials: [],
        costMicroUsd: 0,
        unknownCostUses: 0,
      },
    }),
    ...routes,
  };
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    const call: Sent = {
      method: init?.method ?? 'GET',
      url: url.replace('/api/setup/lab', ''),
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    };
    sent.push(call);
    const route = all[`${call.method} ${call.url}`] ?? all[`${call.method} ${call.url.split('?')[0]}`];
    if (!route) return new Response('{"code":"NOT_FOUND"}', { status: 404 });
    const reply = await route(call);
    return new Response(JSON.stringify(reply.body), { status: reply.status ?? 200 });
  });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      {page}
    </QueryClientProvider>,
  );
  return {
    sent,
    posts: () => sent.filter((s) => s.method !== 'GET' && s.url !== '/tests/estimate'),
    gets: (url: string) => sent.filter((s) => s.method === 'GET' && s.url === url).length,
  };
}

export const button = (name: string | RegExp) => screen.findByRole<HTMLButtonElement>('button', { name });
export const click = async (name: string | RegExp) => fireEvent.click(await button(name));
export const input = (label: string) => screen.findByLabelText<HTMLInputElement>(label);
export const type = async (label: string, value: string) => fireEvent.change(await input(label), { target: { value } });
/** A model chosen in the searchable picker. */
export async function pickModel(label: string, option: RegExp) {
  fireEvent.click(await screen.findByRole('combobox', { name: label }));
  fireEvent.click(await screen.findByRole('option', { name: option }));
}
