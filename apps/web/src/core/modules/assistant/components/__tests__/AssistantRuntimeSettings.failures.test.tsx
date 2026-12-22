// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { renderWithToasts as render } from './AssistantRuntimeSettings.testUtils';
import { ToastProvider } from '@/core/components/ui/Toast';
import { createDefaultAssistantConfig } from '../assistantRuntimeHelpers';
import type { AssistantRuntimeConfig } from '@/core/types/assistantRuntime';

const refresh = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh, push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/setup/agentes/general',
}));
vi.mock('@/core/auth/useEffectivePermissions', () => ({
  useEffectivePermissions: () => ({
    permissions: new Set(['tool.assistant-runtime:execute']),
    loading: false,
    error: null,
  }),
}));

const actions = vi.hoisted(() => ({
  listAssistantRuntimeConfigsAction: vi.fn(),
  patchAssistantRuntimeConfigAction: vi.fn(),
  previewAssistantRuntimeConfigAction: vi.fn(),
  chatTestAssistantRuntimeConfigAction: vi.fn(),
  chatTestRealAssistantRuntimeConfigAction: vi.fn(),
  publishAssistantRuntimeConfigAction: vi.fn(),
  archiveAssistantRuntimeConfigAction: vi.fn(),
  duplicateAssistantRuntimeConfigAction: vi.fn(),
}));
vi.mock('@/core/modules/assistant/lib/assistantRuntimeActions', () => actions);

const { default: AssistantRuntimeSettings } = await import('../AssistantRuntimeSettings');

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

const draft = {
  id: 'c1',
  version: 1,
  status: 'draft',
  templateMarkdown: 'A',
  assistantConfig: createDefaultAssistantConfig(),
} as unknown as AssistantRuntimeConfig;

const raw = () => new Error('An error occurred in the Server Components render. digest 42');

describe('assistant failures', () => {
  it('a failed load offers «Reintentar», and the reloaded versions show', () => {
    const view = render(<AssistantRuntimeSettings initialError={{ message: 'No se pudo cargar.' }} />);
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(refresh).toHaveBeenCalledTimes(1);
    view.rerender(
      <ToastProvider>
        <AssistantRuntimeSettings initialItems={[draft]} />
      </ToastProvider>,
    );
    expect(screen.getByLabelText(/Prompt del sistema/i)).toBeTruthy();
  });

  it('publish that throws shows a safe message and can be retried', async () => {
    actions.publishAssistantRuntimeConfigAction.mockRejectedValue(raw());
    render(<AssistantRuntimeSettings initialItems={[draft]} />);
    const publish = screen.getByRole('button', { name: 'Publicar' }) as HTMLButtonElement;
    fireEvent.click(publish);
    expect((await screen.findByRole('alert')).textContent).toBe(
      'No se pudo completar la acción. Intentá de nuevo.',
    );
    await waitFor(() => expect(publish.disabled).toBe(false));
  });

  it('preview that throws leaves the loading state', async () => {
    actions.previewAssistantRuntimeConfigAction.mockRejectedValue(raw());
    render(<AssistantRuntimeSettings initialItems={[draft]} />);
    fireEvent.click(screen.getByRole('button', { name: 'Vista previa' }));
    const dialog = screen.getByRole('dialog');
    expect((await within(dialog).findByRole('alert')).textContent).toBe(
      'No se pudo generar la vista previa. Intentá de nuevo.',
    );
    expect(dialog.textContent).not.toContain('Generando');
  });

  it.each([
    ['Probar en chat', 'Enviar'],
    ['Probar en chat real', 'Enviar al flujo real'],
  ])('«%s» that throws shows a safe message and can be sent again', async (open, send) => {
    actions.chatTestAssistantRuntimeConfigAction.mockRejectedValue(raw());
    actions.chatTestRealAssistantRuntimeConfigAction.mockRejectedValue(raw());
    render(
      <AssistantRuntimeSettings
        initialItems={[draft, { ...draft, id: 'c0', version: 0, status: 'published' }]}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: open }));
    const dialog = screen.getByRole('dialog');
    fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'hola' } });
    const button = within(dialog).getByRole('button', { name: send }) as HTMLButtonElement;
    fireEvent.click(button);
    expect((await within(dialog).findByRole('alert')).textContent).toBe(
      'No se pudo probar el agente. Intentá de nuevo.',
    );
    expect(button.disabled).toBe(false);
  });
});
