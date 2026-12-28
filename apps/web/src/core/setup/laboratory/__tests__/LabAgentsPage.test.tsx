// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { setupNavFor } from '../../nav';
import { setupSectionsFor } from '../../sections';
import { LabAgentsPage } from '../LabAgentsPage';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => undefined }),
  usePathname: () => '/setup/laboratorio/agentes',
}));

function open(...replies: { status?: number; body: unknown }[]) {
  const asked: string[] = [];
  vi.stubGlobal('fetch', async (input: string) => {
    if (input === '/api/auth/me') return new Response(JSON.stringify({ user: { permissions: ['tool.agent-lab:execute', 'tool.agent-lab-run:execute', 'tool.agent-lab-settings:execute'] } }));
    asked.push(String(input));
    const reply = replies.length > 1 ? replies.shift()! : replies[0];
    return new Response(JSON.stringify(reply.body), { status: reply.status ?? 200 });
  });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <LabAgentsPage />
    </QueryClientProvider>,
  );
  return asked;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Laboratorio › Agentes', () => {
  it('lists each agent with its app and the model in use', async () => {
    const asked = open({
      body: [
        { key: 'vantios', models: [{ model: 'm/a', app: 'arconte' }, { model: 'm/s', app: 'sellium' }] },
        { key: 'arconte-reading', models: [{ model: 'google/gemini-3.1-flash-lite' }] },
        { key: 'chat-summary', models: [] },
        { key: 'from-a-newer-api', models: [{ model: 'x' }] },
      ],
    });
    const table = await screen.findByRole('table', { name: 'Agentes' });
    await within(table).findByRole('link', { name: 'Probar Lectura de facturas' });
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows.map((r) => r.textContent)).toEqual([
      'VantiOSVantiOSEn Arconte: m/aEn Sellium: m/s',
      'Lectura de facturasArcontegoogle/gemini-3.1-flash-liteProbar',
      'Resumen de conversacionesSelliumSin modelo configurado',
    ]);
    expect(asked).toEqual(['/api/setup/lab/agents']);
    expect((await within(table).findByRole('link', { name: 'Probar Lectura de facturas' })).getAttribute('href')).toBe(
      '/setup/laboratorio/agentes?agente=arconte-reading',
    );
  });

  it('says so when the company has no agent', async () => {
    open({ body: [] });
    expect(await screen.findByText('Esta empresa todavía no tiene agentes')).toBeTruthy();
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('a failure is told apart from an empty list and can be tried again', async () => {
    open({ status: 500, body: {} }, { body: [{ key: 'vantios', models: [{ model: 'm/x' }] }] });
    expect((await screen.findByRole('alert')).textContent).toBe('No se pudieron cargar los agentes.');
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(await screen.findByText('m/x')).toBeTruthy();
  });
});

describe('the menu', () => {
  const areas = (permissions: string[]) => setupNavFor(setupSectionsFor(['arconte'], permissions));

  it('has Laboratorio as its own area, after Aplicaciones, only with the grant', () => {
    expect(areas(['setup:manage']).map((s) => s.LABEL)).not.toContain('Laboratorio');
    const shown = areas(['setup:manage', 'tool.agent-lab:execute']);
    expect(shown.slice(-2).map((s) => s.LABEL)).toEqual(['Aplicaciones', 'Laboratorio']);
    expect(shown.at(-1)?.items.map((i) => [i.LABEL, i.HREF])).toEqual([
      ['Agentes', '/setup/laboratorio/agentes'],
      ['Ajustes', '/setup/laboratorio/ajustes'],
    ]);
  });
});
