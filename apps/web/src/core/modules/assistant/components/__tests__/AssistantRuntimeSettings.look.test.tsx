// @vitest-environment jsdom
// Setup redesign (T9 · S1, S15): the editor is a list of rows, one per theme, and its windows say
// what they do in plain words.
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, within } from '@testing-library/react';
import { renderWithToasts as render } from './AssistantRuntimeSettings.testUtils';
import type { AssistantRuntimeConfig } from '@/core/types/assistantRuntime';
import { createDefaultAssistantConfig } from '../assistantRuntimeHelpers';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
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
  previewAssistantRuntimeConfigAction: vi.fn(),
  chatTestRealAssistantRuntimeConfigAction: vi.fn(),
}));
vi.mock('@/core/modules/assistant/lib/assistantRuntimeActions', () => ({
  listAssistantRuntimeConfigsAction: vi.fn(),
  patchAssistantRuntimeConfigAction: vi.fn(),
  chatTestAssistantRuntimeConfigAction: vi.fn(),
  publishAssistantRuntimeConfigAction: vi.fn(),
  archiveAssistantRuntimeConfigAction: vi.fn(),
  duplicateAssistantRuntimeConfigAction: vi.fn(),
  ...actions,
}));

const { default: AssistantRuntimeSettings } = await import('../AssistantRuntimeSettings');

function config(version: number, status: 'draft' | 'published'): AssistantRuntimeConfig {
  return {
    id: `cfg-${version}`,
    tenantId: 'acme',
    botId: 'acme-web',
    status,
    version,
    templateMarkdown: 'Sos {{assistant.name}}.',
    assistantConfig: createDefaultAssistantConfig(),
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    publishedAt: null,
    createdBy: 'admin',
    updatedBy: 'admin',
    approvedBy: null,
  };
}
const items = [config(2, 'draft'), config(1, 'published')];
const row = (name: string) => screen.getByText(name, { selector: 'summary *' }).closest('details') as HTMLElement;

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('AssistantRuntimeSettings rows', () => {
  it('keeps each theme behind its own row, closed until it is opened', () => {
    render(<AssistantRuntimeSettings initialItems={items} />);
    const fields: [string, RegExp][] = [
      ['Cómo se presenta', /Nombre del agente/],
      ['Cómo habla', /Estilo y tono base/],
      ['Qué pide y qué ofrece', /Llamada a la acción/],
      ['Instrucciones', /Prompt del sistema/],
    ];
    for (const [name, field] of fields) {
      expect((row(name) as HTMLDetailsElement).open).toBe(false);
      expect(within(row(name)).getByLabelText(field)).toBeTruthy();
    }
    expect(within(row('Textos de los estilos')).getByText('Estilos base')).toBeTruthy();
  });

  it('says the security rules cannot be edited without technical words', () => {
    render(<AssistantRuntimeSettings initialItems={items} />);
    expect(document.body.textContent).not.toMatch(/guardrails|backend/i);
  });
});

describe('AssistantRuntimeSettings windows', () => {
  const dialogOf = (opener: string) => {
    fireEvent.click(screen.getByRole('button', { name: opener }));
    return screen.getByRole('dialog');
  };

  it.each(['Vista previa', 'Probar en chat', 'Probar en chat real'])(
    '«%s» is described, fills a phone and closes from its buttons',
    (opener) => {
      actions.previewAssistantRuntimeConfigAction.mockReturnValue(new Promise(() => {}));
      render(<AssistantRuntimeSettings initialItems={items} />);
      const dialog = dialogOf(opener);
      expect(dialog.getAttribute('aria-describedby')).toBeTruthy();
      expect(dialog.getAttribute('data-mobile-sheet')).toBe('true');
      const footer = within(dialog).getByTestId('modal-shell-footer');
      fireEvent.click(within(footer).getByRole('button', { name: /^(Cancelar|Listo)$/ }));
      expect(screen.queryByRole('dialog')).toBeNull();
    },
  );

  it('shows the answer of the real flow with its test code, without infrastructure names', async () => {
    actions.chatTestRealAssistantRuntimeConfigAction.mockResolvedValue({
      ok: true,
      value: { responseText: 'Hola', sessionId: 'arc-test-123', usedConfig: 'published', model: 'm-1' },
    });
    render(<AssistantRuntimeSettings initialItems={items} />);
    const dialog = dialogOf('Probar en chat real');
    fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'hola' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Enviar al flujo real' }));
    expect(await within(dialog).findByText('Hola')).toBeTruthy();
    expect(dialog.textContent).toContain('arc-test-123');
    expect(dialog.textContent).toContain('m-1');
    expect(dialog.textContent).not.toMatch(/n8n|gateway|chat_messages|console_messages|usedConfig|sessionId/);
  });

  it('does not say the real test keeps a conversation', () => {
    render(<AssistantRuntimeSettings initialItems={items} />);
    const dialog = dialogOf('Probar en chat real');
    expect(dialog.textContent).toContain('La conversación no se guarda.');
    expect(dialog.textContent).not.toMatch(/queda guardada/);
  });

  it('lists the missing data of a preview', async () => {
    actions.previewAssistantRuntimeConfigAction.mockResolvedValue({
      ok: true,
      value: { renderedPrompt: 'Sos Ana.', unrenderedPlaceholders: ['{{nombre}}'], charCount: 8, versionOfTemplate: 2 },
    });
    render(<AssistantRuntimeSettings initialItems={items} />);
    const dialog = dialogOf('Vista previa');
    expect(await within(dialog).findByText('Datos sin completar')).toBeTruthy();
    expect(dialog.textContent).toContain('{{nombre}}');
  });
});
