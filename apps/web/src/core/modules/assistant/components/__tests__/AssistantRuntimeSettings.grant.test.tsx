// @vitest-environment jsdom
//
// Writing the assistant runtime needs `tool.assistant-runtime:execute` (arconte-fls-followups T8):
// without it, or while the permissions are unknown, the page only shows.

import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, screen } from '@testing-library/react';
import { renderWithToasts as render } from './AssistantRuntimeSettings.testUtils';
import type { AssistantRuntimeConfig } from '@/core/types/assistantRuntime';
import { createDefaultAssistantConfig } from '../assistantRuntimeHelpers';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/setup/agentes/general',
}));

const useEffectivePermissions = vi.fn();
vi.mock('@/core/auth/useEffectivePermissions', () => ({
  useEffectivePermissions: () => useEffectivePermissions(),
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

function config(status: 'draft' | 'published'): AssistantRuntimeConfig {
  return {
    id: `cfg-${status}`,
    tenantId: 'acme',
    botId: 'acme-web',
    status,
    version: 1,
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

const WRITE_CONTROLS = ['Publicar', 'Duplicar', 'Archivar', 'Guardar borrador', 'Descartar cambios'];

function offered(): string[] {
  return WRITE_CONTROLS.filter((name) => screen.queryByRole('button', { name }));
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('AssistantRuntimeSettings write grant', () => {
  it('offers the draft write controls with the grant', () => {
    useEffectivePermissions.mockReturnValue({
      permissions: new Set(['tool.assistant-runtime:execute']),
      loading: false,
      error: null,
    });
    render(<AssistantRuntimeSettings initialItems={[config('draft')]} />);
    expect(offered()).toEqual(['Publicar', 'Guardar borrador', 'Descartar cambios']);
    expect(screen.queryByText(/Solo lectura/)).toBeNull();
  });

  it('offers duplicate and archive on a published version with the grant', () => {
    useEffectivePermissions.mockReturnValue({
      permissions: new Set(['tool.assistant-runtime:execute']),
      loading: false,
      error: null,
    });
    render(<AssistantRuntimeSettings initialItems={[config('published')]} />);
    expect(offered()).toEqual(['Duplicar', 'Archivar']);
  });

  it.each([
    ['without the grant', { permissions: new Set(['setup:manage']), loading: false, error: null }],
    ['while permissions load', { permissions: new Set<string>(), loading: true, error: null }],
    ['when /me failed', { permissions: new Set<string>(), loading: false, error: 'HTTP 500' }],
  ])('is read-only %s, for a draft and a published version', (_, state) => {
    useEffectivePermissions.mockReturnValue(state);
    for (const status of ['draft', 'published'] as const) {
      render(<AssistantRuntimeSettings initialItems={[config(status)]} />);
      expect(offered()).toEqual([]);
      expect(screen.getByText(/Solo lectura/)).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Vista previa' })).toBeTruthy();
      expect(screen.queryByLabelText('Prompt del sistema')?.tagName).not.toBe('TEXTAREA');
      cleanup();
    }
  });
});
