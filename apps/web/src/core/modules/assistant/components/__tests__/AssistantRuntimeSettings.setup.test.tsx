// @vitest-environment jsdom
//
// Setup redesign (T8 · S2, S7, S10): a throwing save recovers with a retry
// toast, the empty state is actionable, and the page speaks of the
// «asistente del chat» with Setup breadcrumbs.

import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { renderWithToasts as render } from './AssistantRuntimeSettings.testUtils';

vi.mock('@/core/auth/useEffectivePermissions', () => ({
  useEffectivePermissions: () => ({
    permissions: new Set(['tool.assistant-runtime:execute']),
    loading: false,
    error: null,
  }),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/setup/agentes/general',
}));

const patchAssistantRuntimeConfigAction = vi.fn();

vi.mock('@/core/modules/assistant/lib/assistantRuntimeActions', () => ({
  listAssistantRuntimeConfigsAction: vi.fn(),
  patchAssistantRuntimeConfigAction: (...args: unknown[]) =>
    patchAssistantRuntimeConfigAction(...args),
  previewAssistantRuntimeConfigAction: vi.fn(),
  chatTestAssistantRuntimeConfigAction: vi.fn(),
  publishAssistantRuntimeConfigAction: vi.fn(),
  archiveAssistantRuntimeConfigAction: vi.fn(),
  duplicateAssistantRuntimeConfigAction: vi.fn(),
}));

const { default: AssistantRuntimeSettings } = await import('../AssistantRuntimeSettings');

import type { AssistantRuntimeConfig } from '@/core/types/assistantRuntime';

function makeConfig(overrides: Partial<AssistantRuntimeConfig> = {}): AssistantRuntimeConfig {
  return {
    id: 'cfg-1',
    tenantId: 'bravik',
    botId: 'bravik-web',
    status: 'draft',
    version: 1,
    templateMarkdown: 'Hola',
    assistantConfig: {
      identity: { name: 'Bravik', role: 'Asistente comercial' },
      communication: {
        language: 'es-AR',
        formality: 'cercano-profesional',
        regionalStyle: 'rioplatense suave',
        verbosity: 'breve',
        technicalLevel: 'intermedio',
        emojiPolicy: 'emojis mínimos',
      },
      conversation: { askNamePolicy: 'once_if_unknown' },
      commercial: { primaryCta: 'Conocé nuestros planes' },
    },
    createdAt: '2024-01-01T00:00:00.000Z',
    updatedAt: '2024-01-01T00:00:00.000Z',
    publishedAt: null,
    createdBy: 'admin',
    updatedBy: 'admin',
    approvedBy: null,
    ...overrides,
  };
}

beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('AssistantRuntimeSettings — page header (S10)', () => {
  it('titles the page «Asistente del chat» with a single Setup breadcrumb trail', () => {
    render(<AssistantRuntimeSettings initialItems={[makeConfig()]} />);
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Asistente del chat');
    const crumbs = screen.getAllByRole('navigation', { name: 'Migas' });
    expect(crumbs).toHaveLength(1);
    expect(within(crumbs[0]).getByText('Sellium')).toBeDefined();
    expect(crumbs[0].textContent).toContain('Asistente del chat');
    expect(document.body.textContent ?? '').not.toMatch(/asignado a este bot/i);
  });
});

describe('AssistantRuntimeSettings — empty state (S2)', () => {
  it('says what is missing and what to do, without pointing at a backend tool', () => {
    render(<AssistantRuntimeSettings initialItems={[]} />);
    const status = screen.getAllByRole('status').find((el) => /todav\u00eda/i.test(el.textContent ?? ''));
    expect(status).toBeDefined();
    const text = status?.textContent ?? '';
    expect(text).toMatch(/asistente del chat/i);
    expect(text).not.toMatch(/herramienta de recuperaci\u00f3n/i);
    expect(text).not.toMatch(/backend/i);
    expect(text).toMatch(/soporte/i);
  });
});

describe('AssistantRuntimeSettings — save that throws (L3)', () => {
  async function editAndSave() {
    render(<AssistantRuntimeSettings initialItems={[makeConfig()]} />);
    const textarea = screen.getByLabelText(/Prompt del sistema/i) as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: 'Hola mundo' } });
    fireEvent.click(screen.getByRole('button', { name: /Guardar borrador/i }));
    return textarea;
  }

  it('leaves «Guardando…», keeps the edit and offers «Reintentar» in an error toast', async () => {
    patchAssistantRuntimeConfigAction.mockRejectedValueOnce(new Error('network down'));
    const textarea = await editAndSave();

    await screen.findByText('No se pudo guardar. Reintentá.');
    expect(screen.queryByText('Guardando…')).toBeNull();
    expect(textarea.value).toBe('Hola mundo');
    const save = screen.getByRole('button', { name: /Guardar borrador/i }) as HTMLButtonElement;
    expect(save.disabled).toBe(false);

    patchAssistantRuntimeConfigAction.mockResolvedValueOnce({
      ok: true,
      value: makeConfig({ templateMarkdown: 'Hola mundo' }),
    });
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    await waitFor(() => expect(patchAssistantRuntimeConfigAction).toHaveBeenCalledTimes(2));
    expect(patchAssistantRuntimeConfigAction).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: 'cfg-1', templateMarkdown: 'Hola mundo' }),
    );
    await waitFor(() => expect(screen.queryByText('No se pudo guardar. Reintentá.')).toBeNull());
  });
});
