// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MessageRow } from '../MessageRow';
import type { ChatMessage } from '../chatTypes';

afterEach(cleanup);

const finished = {
  id: 'm1',
  role: 'assistant',
  content: 'Hay 4 documentos con alertas.',
  steps: [
    {
      callId: 'c1',
      tool: 'arconte.list_docs',
      label: 'Revisando documentos de Arconte…',
      status: 'ok',
      durationMs: 142,
      summary: '4 documentos',
    },
  ],
  streaming: false,
  stopped: false,
  error: null,
} as unknown as ChatMessage;

function renderRow(extra: { showToolIds?: boolean } = {}) {
  render(
    <MessageRow
      message={finished}
      username="Lucía"
      showSteps
      onResume={() => {}}
      onDecide={() => {}}
      {...extra}
    />,
  );
}

describe('MessageRow tool summary', () => {
  it('names each tool in plain Spanish for the user, never by its internal id', () => {
    renderRow();
    expect(screen.getByText('Usó 1 herramienta · 0,1 s', { exact: false })).toBeTruthy();
    expect(screen.queryByText('arconte.list_docs')).toBeNull();
    expect(screen.getByText('Revisando documentos de Arconte')).toBeTruthy();
    expect(screen.getByText('4 documentos')).toBeTruthy();
  });

  it('shows the internal tool id only when asked (Setup playground)', () => {
    renderRow({ showToolIds: true });
    expect(screen.getByText('arconte.list_docs')).toBeTruthy();
  });
});

describe('MessageRow thumbs (S28)', () => {
  const saved = { ...finished, serverId: 'srv-1' } as ChatMessage;
  const row = (message: ChatMessage, onFeedback?: (id: string, next: unknown) => Promise<boolean>) =>
    render(
      <MessageRow
        message={message}
        username="Lucía"
        showSteps
        onResume={() => {}}
        onDecide={() => {}}
        onFeedback={onFeedback as never}
      />,
    );

  it('shows the thumbs only for an answer the server stored, and reports the mark with the row id', async () => {
    const calls: unknown[] = [];
    row(saved, async (id, next) => {
      calls.push([id, next]);
      return true;
    });
    fireEvent.click(screen.getByRole('button', { name: 'Respuesta útil' }));
    await waitFor(() => expect(calls).toEqual([['m1', { rating: 'up', reason: null, comment: null }]]));
  });

  it('shows the person\'s mark as pressed', () => {
    row({ ...saved, feedback: { rating: 'down', reason: null, comment: null } } as ChatMessage, async () => true);
    expect(screen.getByRole('button', { name: 'Respuesta no útil' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button', { name: 'Respuesta útil' }).getAttribute('aria-pressed')).toBe('false');
  });

  it('has no thumbs without an id from the server or without a way to save (the Setup playground)', () => {
    row(finished, async () => true);
    expect(screen.queryByRole('button', { name: 'Respuesta útil' })).toBeNull();
    cleanup();
    row(saved);
    expect(screen.queryByRole('button', { name: 'Respuesta útil' })).toBeNull();
    // The copy button stays either way.
    expect(screen.getByRole('button', { name: 'Copiar respuesta' })).toBeTruthy();
  });
});

describe('MessageRow Markdown links', () => {
  const renderWithContent = (content: string) =>
    render(
      <MessageRow
        message={{ ...finished, content } as ChatMessage}
        username="Lucía"
        showSteps={false}
        onResume={() => {}}
        onDecide={() => {}}
      />,
    );

  it('renders allowlisted internal entity routes as rich entity chips without target=_blank', () => {
    renderWithContent(
      'Abrí [Factura FAC-001](/arconte/documentos/123) o la [Charla #12](/sellium/chat-console/abc) para ver el detalle.',
    );
    const docLink = screen.getByRole('link', { name: 'Factura FAC-001' });
    expect(docLink.getAttribute('href')).toBe('/arconte/documentos/123');
    expect(docLink.getAttribute('target')).toBeNull();
    expect(docLink.className).toContain('vantios-entity-chip');
    expect(docLink.getAttribute('data-kind')).toBe('document');

    const chatLink = screen.getByRole('link', { name: 'Charla #12' });
    expect(chatLink.className).toContain('vantios-entity-chip');
    expect(chatLink.getAttribute('data-kind')).toBe('conversation');
  });

  it('never renders external URLs as internal entity chips even if the path matches', () => {
    renderWithContent(
      'No confiar en [Falsa factura](https://evil.example/arconte/documentos/123) ni en [Documentación](https://example.test/docs).',
    );
    const spoofed = screen.getByRole('link', { name: 'Falsa factura' });
    expect(spoofed.getAttribute('target')).toBe('_blank');
    expect(spoofed.getAttribute('rel')).toBe('noopener noreferrer');
    expect(spoofed.className).not.toContain('vantios-entity-chip');

    const docs = screen.getByRole('link', { name: 'Documentación' });
    expect(docs.getAttribute('href')).toBe('https://example.test/docs');
    expect(docs.getAttribute('target')).toBe('_blank');
    expect(docs.getAttribute('rel')).toBe('noopener noreferrer');
  });

  it('does not turn protocol-relative or javascript URLs into anchors', () => {
    renderWithContent(
      'No abrir [Enlace raro](//evil.test/x) ni [XSS](javascript:alert(1)).',
    );
    expect(screen.queryByRole('link', { name: 'Enlace raro' })).toBeNull();
    expect(screen.getByText('Enlace raro')).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'XSS' })).toBeNull();
    expect(screen.getByText('XSS')).toBeTruthy();
  });
});
