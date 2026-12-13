// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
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
