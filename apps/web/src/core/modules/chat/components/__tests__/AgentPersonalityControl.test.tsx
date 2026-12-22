// @vitest-environment jsdom

import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { renderWithQuery as render } from '@/core/lib/query/testUtils';

const useEffectivePermissions = vi.fn();
vi.mock('@/core/auth/useEffectivePermissions', () => ({
  useEffectivePermissions: () => useEffectivePermissions(),
}));

const getPublishedAssistantPersonalityAction = vi.fn();
const applyAssistantPersonalityAction = vi.fn();
vi.mock('@/core/modules/assistant/lib/assistantPersonalityActions', () => ({
  getPublishedAssistantPersonalityAction: (...args: unknown[]) =>
    getPublishedAssistantPersonalityAction(...args),
  applyAssistantPersonalityAction: (...args: unknown[]) =>
    applyAssistantPersonalityAction(...args),
}));

const { default: AgentPersonalityControl } = await import(
  '../AgentPersonalityControl'
);

const personality = {
  identity: { name: 'Lina', role: 'Asesora comercial' },
  communication: {
    language: 'es-AR' as const,
    formality: 'cercano-profesional' as const,
    regionalStyle: 'neutro' as const,
    verbosity: 'breve' as const,
    technicalLevel: 'intermedio' as const,
    emojiPolicy: 'emojis mínimos' as const,
  },
  conversation: { askNamePolicy: 'once_if_unknown' as const },
  commercial: { primaryCta: 'Conocé nuestros planes' },
};

beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
  useEffectivePermissions.mockReturnValue({
    permissions: new Set(['setup:manage', 'tool.assistant-runtime:execute']),
    loading: false,
    error: null,
  });
  getPublishedAssistantPersonalityAction.mockResolvedValue({
    ok: true,
    value: { assistantConfig: personality, version: 3 },
  });
});

describe('AgentPersonalityControl', () => {
  it('hides the gear when chat grants exist without setup:manage', () => {
    useEffectivePermissions.mockReturnValue({
      permissions: new Set(['tool.chat-console-read:execute', 'tool.chat-console-send:execute']),
      loading: false,
      error: null,
    });
    render(<AgentPersonalityControl />);
    expect(
      screen.queryByRole('button', { name: 'Personalidad del agente' }),
    ).toBeNull();
  });

  it('hides the gear with setup:manage but without the assistant grant', () => {
    useEffectivePermissions.mockReturnValue({
      permissions: new Set(['setup:manage', 'tool.chat-console-read:execute']),
      loading: false,
      error: null,
    });
    render(<AgentPersonalityControl />);
    expect(
      screen.queryByRole('button', { name: 'Personalidad del agente' }),
    ).toBeNull();
  });

  it('hides the gear when /me has no grants yet', () => {
    useEffectivePermissions.mockReturnValue({
      permissions: new Set(),
      loading: false,
      error: null,
    });
    render(<AgentPersonalityControl />);
    expect(
      screen.queryByRole('button', { name: 'Personalidad del agente' }),
    ).toBeNull();
  });

  it('opens the modal and loads published personality', async () => {
    render(<AgentPersonalityControl />);
    fireEvent.click(
      screen.getByRole('button', { name: 'Personalidad del agente' }),
    );
    expect(await screen.findByRole('dialog')).toBeTruthy();
    await waitFor(() => {
      expect(screen.getByDisplayValue('Lina')).toBeTruthy();
    });
    expect(screen.queryByText(/versión publicada/i)).toBeNull();
    expect(screen.queryByLabelText('Rol')).toBeNull();
    expect(screen.queryByLabelText('Idioma')).toBeNull();
    expect(screen.queryByLabelText('Pedir nombre')).toBeNull();
    expect(screen.queryByLabelText('Llamada a la acción')).toBeNull();
    expect(screen.getByLabelText('Estilo y tono base').tagName.toLowerCase()).toBe(
      'select',
    );
    expect(screen.getByLabelText('Amable').tagName.toLowerCase()).toBe('select');
    expect(screen.getByLabelText('Cómo habla')).toBeTruthy();
  });

  it('saves a name change and keeps language, CTA, and ask-name', async () => {
    applyAssistantPersonalityAction.mockResolvedValue({
      ok: true,
      value: {
        assistantConfig: {
          ...personality,
          identity: { name: 'Nora', role: 'Asesora comercial' },
        },
        version: 4,
      },
    });
    render(<AgentPersonalityControl />);
    fireEvent.click(
      screen.getByRole('button', { name: 'Personalidad del agente' }),
    );
    const name = await screen.findByDisplayValue('Lina');
    fireEvent.change(name, { target: { value: 'Nora' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
    await waitFor(() => {
      expect(applyAssistantPersonalityAction).toHaveBeenCalledWith(
        expect.objectContaining({
          identity: { name: 'Nora', role: 'Asesora comercial' },
          communication: expect.objectContaining({
            language: 'es-AR',
            baseStyle: 'franco',
            warmth: 'predeterminado',
            emojiLevel: 'predeterminado',
          }),
          conversation: { askNamePolicy: 'once_if_unknown' },
          commercial: { primaryCta: 'Conocé nuestros planes' },
        }),
      );
    });
    expect(await screen.findByText(/el bot ya habla así/i)).toBeTruthy();
  });

  it('saves a base style change', async () => {
    applyAssistantPersonalityAction.mockResolvedValue({
      ok: true,
      value: {
        assistantConfig: {
          ...personality,
          communication: {
            ...personality.communication,
            baseStyle: 'eficiente',
            formality: 'profesional',
          },
        },
        version: 5,
      },
    });
    render(<AgentPersonalityControl />);
    fireEvent.click(
      screen.getByRole('button', { name: 'Personalidad del agente' }),
    );
    await screen.findByDisplayValue('Lina');
    fireEvent.change(screen.getByLabelText('Estilo y tono base'), {
      target: { value: 'eficiente' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
    await waitFor(() => {
      expect(applyAssistantPersonalityAction).toHaveBeenCalledWith(
        expect.objectContaining({
          communication: expect.objectContaining({
            baseStyle: 'eficiente',
            formality: 'profesional',
          }),
        }),
      );
    });
  });

  it('saves a custom how-it-speaks text', async () => {
    applyAssistantPersonalityAction.mockResolvedValue({
      ok: true,
      value: {
        assistantConfig: {
          ...personality,
          communication: {
            ...personality.communication,
            regionalStyle: 'tuteá, voseo, sin lunfardo pesado',
          },
        },
        version: 5,
      },
    });
    render(<AgentPersonalityControl />);
    fireEvent.click(
      screen.getByRole('button', { name: 'Personalidad del agente' }),
    );
    const style = await screen.findByLabelText('Cómo habla');
    fireEvent.change(style, {
      target: { value: 'tuteá, voseo, sin lunfardo pesado' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
    await waitFor(() => {
      expect(applyAssistantPersonalityAction).toHaveBeenCalledWith(
        expect.objectContaining({
          communication: expect.objectContaining({
            language: 'es-AR',
            regionalStyle: 'tuteá, voseo, sin lunfardo pesado',
          }),
          conversation: { askNamePolicy: 'once_if_unknown' },
          commercial: { primaryCta: 'Conocé nuestros planes' },
        }),
      );
    });
  });

  it('retries the load after an error and shows the personality', async () => {
    getPublishedAssistantPersonalityAction
      .mockResolvedValueOnce({ ok: false, error: 'sin conexion' })
      .mockResolvedValue({ ok: true, value: { assistantConfig: personality, version: 3 } });
    render(<AgentPersonalityControl />);
    fireEvent.click(
      screen.getByRole('button', { name: 'Personalidad del agente' }),
    );
    await screen.findByText('sin conexion');
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    await screen.findByDisplayValue('Lina');
    expect(getPublishedAssistantPersonalityAction).toHaveBeenCalledTimes(2);
  });

  it('reloads on every open and drops unsaved edits', async () => {
    render(<AgentPersonalityControl />);
    const gear = screen.getByRole('button', { name: 'Personalidad del agente' });
    expect(getPublishedAssistantPersonalityAction).not.toHaveBeenCalled();
    fireEvent.click(gear);
    const name = await screen.findByDisplayValue('Lina');
    fireEvent.change(name, { target: { value: 'Otra' } });
    expect(screen.getByDisplayValue('Otra')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar personalidad' }));
    fireEvent.click(gear);
    await screen.findByDisplayValue('Lina');
    expect(getPublishedAssistantPersonalityAction).toHaveBeenCalledTimes(2);
  });
});
