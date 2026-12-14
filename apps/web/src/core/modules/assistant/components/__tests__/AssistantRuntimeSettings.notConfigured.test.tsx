// @vitest-environment jsdom
// T10 / S12, S13: when the server is not connected to the assistant the page is a calm empty state:
// no red alert and no technical names.
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, screen } from '@testing-library/react';
import { renderWithToasts as render } from './AssistantRuntimeSettings.testUtils';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/setup/agentes/general',
}));
vi.mock('@/core/modules/assistant/lib/assistantRuntimeActions', () => ({
  listAssistantRuntimeConfigsAction: vi.fn(),
  patchAssistantRuntimeConfigAction: vi.fn(),
  previewAssistantRuntimeConfigAction: vi.fn(),
  chatTestAssistantRuntimeConfigAction: vi.fn(),
  publishAssistantRuntimeConfigAction: vi.fn(),
  archiveAssistantRuntimeConfigAction: vi.fn(),
  duplicateAssistantRuntimeConfigAction: vi.fn(),
}));

const { default: AssistantRuntimeSettings } = await import('../AssistantRuntimeSettings');

afterEach(cleanup);

describe('AssistantRuntimeSettings not configured', () => {
  it('shows a calm empty state without alert nor environment variable names', () => {
    render(<AssistantRuntimeSettings notConfigured />);
    expect(screen.getByRole('heading', { level: 1, name: 'Asistente del chat' })).toBeTruthy();
    const state = screen.getByRole('status');
    expect(state.textContent).toContain('El asistente del chat todavía no está conectado en este entorno.');
    expect(state.textContent).toContain('Pedile a quien administra la instalación que lo conecte.');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(document.body.textContent).not.toMatch(/ASSISTANT_RUNTIME|_ID|CONFIGURATION_ERROR|variables?\b/i);
  });

  it('does not show raw error codes when the list fails to load', () => {
    render(
      <AssistantRuntimeSettings initialError={{ message: 'No se pudo obtener la lista de versiones.', code: 'INTERNAL_ERROR' }} />,
    );
    expect(screen.getByRole('alert').textContent).toContain('No se pudo obtener la lista de versiones.');
    expect(document.body.textContent).not.toContain('INTERNAL_ERROR');
  });
});
