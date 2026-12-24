// @vitest-environment jsdom

import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { renderWithQuery } from '@/core/lib/query/testUtils';
import { problem, reply } from './chatApiFixtures';

vi.mock('@/core/auth/useEffectivePermissions', () => ({
  useEffectivePermissions: () => ({ permissions: new Set(['tool.chat-console-read:execute', 'tool.chat-console-summarize:execute', 'tool.chat-console-take-control:execute', 'tool.chat-console-return-control:execute']), roleKey: 'admin', loading: false, error: null }),
}));

const { default: SummarizeButton } = await import('../SummarizeButton');

const fetchMock = vi.fn();
beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const run = async () => {
  renderWithQuery(<SummarizeButton conversationId="c1" />);
  fireEvent.click(screen.getByRole('button', { name: 'Resumir con IA' }));
};

describe('Resumen tab summarize', () => {
  it('posts to the BFF route and shows the summary without a model name', async () => {
    fetchMock.mockResolvedValue(
      reply({ body: { summary: 'Reclama un pedido demorado.', model: 'openai/gpt-4o-mini', usage: { promptTokens: 120, completionTokens: 35 } } }),
    );
    await run();
    await waitFor(() => expect(screen.getByTestId('summary-body').textContent).toBe('Reclama un pedido demorado.'));
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/chat/conversations/c1/summarize');
    expect(init.method).toBe('POST');
    expect(screen.queryByText('openai/gpt-4o-mini')).toBeNull();
    expect(screen.queryByText(/in ·/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Volver a resumir' })).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('accepts a summary without usage counts (the API omits them when unknown)', async () => {
    fetchMock.mockResolvedValue(reply({ body: { summary: 'Sin consumo.', usage: {} } }));
    await run();
    await waitFor(() => expect(screen.getByTestId('summary-body').textContent).toBe('Sin consumo.'));
    expect(screen.queryByText(/ in · /)).toBeNull();
  });

  it.each([
    [503, 'UPSTREAM_NOT_CONFIGURED', 'summarize provider is not configured', 'El resumen con IA no está configurado. Avisale al administrador.'],
    [502, 'UPSTREAM_ERROR', 'upstream returned 500', 'El servicio de IA no respondió bien. Reintentá en un momento.'],
    [504, 'UPSTREAM_TIMEOUT', 'upstream timed out', 'El servicio de IA tardó demasiado en responder. Reintentá en un momento.'],
    [403, 'MODULE_NOT_LICENSED', 'module not licensed', 'El módulo de chat no está habilitado para tu organización.'],
    [403, 'FORBIDDEN', 'forbidden', 'No tenés permiso para hacer esto.'],
    [404, 'CONVERSATION_NOT_FOUND', 'conversation not found', 'La conversación ya no existe.'],
  ])('maps %i %s to Spanish without showing the backend detail', async (status, code, detail, spanish) => {
    fetchMock.mockResolvedValue(reply(problem(status, code, detail)));
    await run();
    expect((await screen.findByRole('alert')).textContent).toBe(spanish);
    expect(screen.queryByText(detail)).toBeNull();
    expect(screen.queryByTestId('summary-body')).toBeNull();
    // The operator can retry.
    expect((screen.getByRole('button', { name: 'Resumir con IA' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('maps the BFF 502/504 of an unreachable backend (no problem document) to the same copy', async () => {
    fetchMock.mockResolvedValue(reply({ status: 504, body: { error: 'El servicio de chat no respondió a tiempo.' } }));
    await run();
    expect((await screen.findByRole('alert')).textContent).toBe(
      'El servicio de IA tardó demasiado en responder. Reintentá en un momento.',
    );
  });

  it('reports a network failure', async () => {
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));
    await run();
    expect((await screen.findByRole('alert')).textContent).toBe(
      'No hay conexión con el servidor. Revisá tu red y reintentá.',
    );
  });
});
