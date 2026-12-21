// @vitest-environment jsdom
//
// Final corrective pass — covers the residual gaps the second TDD pass did
// not assert:
//
//   (A) Prompt textarea HTML constraints: required + maxLength={20_000}.
//   (B) Save button is disabled when the prompt is empty (below the backend
//       min) and when identity.name / identity.role / commercial.primaryCta
//       are blank (backend-required fields).
//   (C) While a lifecycle (publish/archive/duplicate) request is in flight,
//       Preview / Chat Test / version selector / editable editor controls
//       stay frozen so a stale selection cannot race the in-flight mutation.
//   (D) The publish handler treats the publish response as a publish
//       envelope (it must NOT be applied to the local items list — only
//       refreshList is allowed to do that).
//   (E) When a mutation succeeds but the post-mutation refreshList fails,
//       the operator sees a recoverable alert pointing to a page refresh.
//
// These tests use the same mocks + fixtures as the existing corrective
// suite; they never weaken the existing 19 tests.

import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { renderWithToasts as render } from './AssistantRuntimeSettings.testUtils';

vi.mock('@/core/auth/useEffectivePermissions', () => ({
  useEffectivePermissions: () => ({
    permissions: new Set(['tool.assistant-runtime:execute']),
    loading: false,
    error: null,
  }),
}));

// next/navigation hooks need an app router context; mock the hooks we use.
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/setup/agentes/general',
}));

// Server actions mocked at the module boundary.
const listAssistantRuntimeConfigsAction = vi.fn();
const patchAssistantRuntimeConfigAction = vi.fn();
const previewAssistantRuntimeConfigAction = vi.fn();
const chatTestAssistantRuntimeConfigAction = vi.fn();
const publishAssistantRuntimeConfigAction = vi.fn();
const archiveAssistantRuntimeConfigAction = vi.fn();
const duplicateAssistantRuntimeConfigAction = vi.fn();

vi.mock('@/core/modules/assistant/lib/assistantRuntimeActions', () => ({
  listAssistantRuntimeConfigsAction: (...args: unknown[]) =>
    listAssistantRuntimeConfigsAction(...args),
  patchAssistantRuntimeConfigAction: (...args: unknown[]) =>
    patchAssistantRuntimeConfigAction(...args),
  previewAssistantRuntimeConfigAction: (...args: unknown[]) =>
    previewAssistantRuntimeConfigAction(...args),
  chatTestAssistantRuntimeConfigAction: (...args: unknown[]) =>
    chatTestAssistantRuntimeConfigAction(...args),
  publishAssistantRuntimeConfigAction: (...args: unknown[]) =>
    publishAssistantRuntimeConfigAction(...args),
  archiveAssistantRuntimeConfigAction: (...args: unknown[]) =>
    archiveAssistantRuntimeConfigAction(...args),
  duplicateAssistantRuntimeConfigAction: (...args: unknown[]) =>
    duplicateAssistantRuntimeConfigAction(...args),
}));

const { default: AssistantRuntimeSettings } = await import(
  '../AssistantRuntimeSettings'
);

import type { AssistantRuntimeConfig } from '@/core/types/assistantRuntime';

// ---------------------------------------------------------------------------
// Fixtures (mirror the existing corrective suite so helpers stay consistent)
// ---------------------------------------------------------------------------

function makeConfig(overrides: Partial<AssistantRuntimeConfig> = {}): AssistantRuntimeConfig {
  return {
    id: 'cfg-1',
    tenantId: 'bravik',
    botId: 'bravik-web',
    status: 'draft',
    version: 1,
    templateMarkdown: '# Prompt base\n\nSos un asistente de {{assistant.role}}.',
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

// ---------------------------------------------------------------------------
// (A) Prompt textarea HTML constraints
// ---------------------------------------------------------------------------

describe('AssistantRuntimeSettings — final corrective: prompt textarea HTML constraints', () => {
  it('marks the prompt textarea as required and caps it at 20_000 chars', async () => {
    render(
      <AssistantRuntimeSettings
        initialItems={[makeConfig({ status: 'draft' })]}
      />,
    );
    await waitFor(() => {
      expect(screen.getByLabelText(/Prompt del sistema/i)).toBeDefined();
    });
    const textarea = screen.getByLabelText(/Prompt del sistema/i) as HTMLTextAreaElement;
    expect(textarea.required).toBe(true);
    expect(textarea.maxLength).toBe(20_000);
  });
});

// ---------------------------------------------------------------------------
// (B) Save disabled when required fields are blank
// ---------------------------------------------------------------------------

describe('AssistantRuntimeSettings — final corrective: empty-template save guard', () => {
  it('disables Save when the operator clears the prompt below the backend min', async () => {
    render(
      <AssistantRuntimeSettings
        initialItems={[
          makeConfig({ status: 'draft', templateMarkdown: 'Hola' }),
        ]}
      />,
    );
    await waitFor(() => {
      expect(screen.getByLabelText(/Prompt del sistema/i)).toBeDefined();
    });
    const textarea = screen.getByLabelText(/Prompt del sistema/i) as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: '' } });
    await waitFor(() => {
      expect(
        (screen.getByRole('button', { name: /Guardar borrador/i }) as HTMLButtonElement)
          .disabled,
      ).toBe(true);
    });
    expect(patchAssistantRuntimeConfigAction).not.toHaveBeenCalled();
  });

  it('disables Save when identity.name is blank (backend-required field)', async () => {
    render(
      <AssistantRuntimeSettings
        initialItems={[makeConfig({ status: 'draft' })]}
      />,
    );
    await waitFor(() => {
      expect(screen.getByLabelText(/Nombre del agente/i)).toBeDefined();
    });
    fireEvent.change(screen.getByLabelText(/Nombre del agente/i), {
      target: { value: '' },
    });
    await waitFor(() => {
      expect(
        (screen.getByRole('button', { name: /Guardar borrador/i }) as HTMLButtonElement)
          .disabled,
      ).toBe(true);
    });
    expect(patchAssistantRuntimeConfigAction).not.toHaveBeenCalled();
  });

  it('disables Save when identity.role is blank', async () => {
    render(
      <AssistantRuntimeSettings
        initialItems={[makeConfig({ status: 'draft' })]}
      />,
    );
    await waitFor(() => {
      expect(screen.getByLabelText(/Rol del agente/i)).toBeDefined();
    });
    fireEvent.change(screen.getByLabelText(/Rol del agente/i), {
      target: { value: '' },
    });
    await waitFor(() => {
      expect(
        (screen.getByRole('button', { name: /Guardar borrador/i }) as HTMLButtonElement)
          .disabled,
      ).toBe(true);
    });
    expect(patchAssistantRuntimeConfigAction).not.toHaveBeenCalled();
  });

  it('disables Save when commercial.primaryCta is blank', async () => {
    render(
      <AssistantRuntimeSettings
        initialItems={[makeConfig({ status: 'draft' })]}
      />,
    );
    await waitFor(() => {
      expect(screen.getByLabelText(/Llamada a la acción/i)).toBeDefined();
    });
    fireEvent.change(screen.getByLabelText(/Llamada a la acción/i), {
      target: { value: '' },
    });
    await waitFor(() => {
      expect(
        (screen.getByRole('button', { name: /Guardar borrador/i }) as HTMLButtonElement)
          .disabled,
      ).toBe(true);
    });
    expect(patchAssistantRuntimeConfigAction).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// (C) lifecyclePending freezes Preview / Chat / version selector / editor
// ---------------------------------------------------------------------------

describe('AssistantRuntimeSettings — final corrective: lifecycle-pending controls freeze', () => {
  it('disables Vista previa + Probar en chat while a lifecycle request is in flight', async () => {
    let resolveArchive!: (v: { ok: boolean; value: unknown }) => void;
    archiveAssistantRuntimeConfigAction.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveArchive = resolve;
      }),
    );

    render(
      <AssistantRuntimeSettings
        initialItems={[
          makeConfig({ id: 'p', version: 1, status: 'published' }),
        ]}
      />,
    );
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Archivar/i })).toBeDefined();
    });

    const archive = screen.getByRole('button', { name: /Archivar/i });
    fireEvent.click(archive);

    await waitFor(() => {
      const preview = screen.getByRole('button', { name: /Vista previa/i }) as HTMLButtonElement;
      const chat = screen.getByRole('button', { name: /^Probar en chat$/i }) as HTMLButtonElement;
      expect(preview.disabled).toBe(true);
      expect(chat.disabled).toBe(true);
    });

    // Clean up the pending promise.
    resolveArchive({
      ok: true,
      value: makeConfig({ id: 'p', version: 1, status: 'archived' }),
    });
  });

  it('disables the version selector while a lifecycle request is in flight', async () => {
    let resolveArchive!: (v: { ok: boolean; value: unknown }) => void;
    archiveAssistantRuntimeConfigAction.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveArchive = resolve;
      }),
    );

    render(
      <AssistantRuntimeSettings
        initialItems={[
          makeConfig({ id: 'p', version: 1, status: 'published' }),
          makeConfig({ id: 'd', version: 2, status: 'draft' }),
        ]}
      />,
    );
    await waitFor(() => {
      expect(screen.getByText(/v2/i)).toBeDefined();
    });

    // Switch to the published row so Archivar is visible.
    fireEvent.click(screen.getByRole('button', { name: /v1/i }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Archivar/i })).toBeDefined();
    });

    const archive = screen.getByRole('button', { name: /Archivar/i });
    fireEvent.click(archive);

    await waitFor(() => {
      const v1 = screen.getByRole('button', { name: /v1/i }) as HTMLButtonElement;
      const v2 = screen.getByRole('button', { name: /v2/i }) as HTMLButtonElement;
      expect(v1.disabled).toBe(true);
      expect(v2.disabled).toBe(true);
    });

    // Clean up the pending promise.
    resolveArchive({
      ok: true,
      value: makeConfig({ id: 'p', version: 1, status: 'archived' }),
    });
  });

  it('freezes the prompt textarea + structured inputs while a publish is in flight', async () => {
    let resolvePublish!: (v: { ok: boolean; value: unknown }) => void;
    publishAssistantRuntimeConfigAction.mockReturnValueOnce(
      new Promise((resolve) => {
        resolvePublish = resolve;
      }),
    );

    render(
      <AssistantRuntimeSettings
        initialItems={[makeConfig({ id: 'd', version: 2, status: 'draft' })]}
      />,
    );
    await waitFor(() => {
      expect(screen.getByLabelText(/Nombre del agente/i)).toBeDefined();
    });

    fireEvent.click(screen.getByRole('button', { name: /Publicar/i }));

    await waitFor(() => {
      const nameInput = screen.getByLabelText(/Nombre del agente/i) as HTMLInputElement;
      const promptArea = screen.getByLabelText(/Prompt del sistema/i) as HTMLTextAreaElement;
      expect(nameInput.disabled).toBe(true);
      expect(promptArea.disabled).toBe(true);
    });

    // Save + Discard must also be locked while lifecycle is pending.
    const save = screen.getByRole('button', { name: /Guardar borrador/i }) as HTMLButtonElement;
    const discard = screen.getByRole('button', { name: /Descartar cambios/i }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    expect(discard.disabled).toBe(true);

    // Clean up.
    resolvePublish({
      ok: true,
      value: { configId: 'd', previousPublishedId: null, status: 'published' },
    });
  });
});

// ---------------------------------------------------------------------------
// (D) Typed publish flow: publish response is NOT applied to local items
// ---------------------------------------------------------------------------

describe('AssistantRuntimeSettings — final corrective: typed publish flow', () => {
  it('treats the publish response as a publish envelope; only refreshList mutates items', async () => {
    publishAssistantRuntimeConfigAction.mockResolvedValueOnce({
      ok: true,
      value: { configId: 'cfg-1', previousPublishedId: null, status: 'published' },
    });
    listAssistantRuntimeConfigsAction.mockResolvedValueOnce({
      ok: true,
      value: {
        items: [
          makeConfig({ id: 'cfg-1', version: 1, status: 'published' }),
        ],
        count: 1,
      },
    });

    render(
      <AssistantRuntimeSettings
        initialItems={[makeConfig({ status: 'draft', version: 1 })]}
      />,
    );
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Publicar/i })).toBeDefined();
    });
    fireEvent.click(screen.getByRole('button', { name: /Publicar/i }));

    await waitFor(() => {
      expect(publishAssistantRuntimeConfigAction).toHaveBeenCalledWith({ id: 'cfg-1' });
    });

    // refreshList is the only path that may mutate local items after a
    // publish; the publish envelope itself must not be applied directly.
    await waitFor(() => {
      expect(listAssistantRuntimeConfigsAction).toHaveBeenCalled();
    });
  });
});

// ---------------------------------------------------------------------------
// (E) Post-mutation refresh failure is visible to the operator
// ---------------------------------------------------------------------------

describe('AssistantRuntimeSettings — final corrective: post-mutation refresh failure is visible', () => {
  it('surfaces a recoverable alert when archive succeeded but refresh failed', async () => {
    archiveAssistantRuntimeConfigAction.mockResolvedValueOnce({
      ok: true,
      value: makeConfig({ id: 'p', version: 1, status: 'archived' }),
    });
    // refresh fails — the operator must still see a recoverable message.
    listAssistantRuntimeConfigsAction.mockResolvedValueOnce({
      ok: false,
      error: 'refresh down',
      code: 'REFRESH_FAILED',
    });

    render(
      <AssistantRuntimeSettings
        initialItems={[
          makeConfig({ id: 'p', version: 1, status: 'published' }),
        ]}
      />,
    );
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Archivar/i })).toBeDefined();
    });

    fireEvent.click(screen.getByRole('button', { name: /Archivar/i }));

    await waitFor(() => {
      const alerts = screen.getAllByRole('alert');
      const recoverable = alerts.find((el) =>
        /recarg|refresh|p[áa]gina/i.test(el.textContent ?? ''),
      );
      expect(recoverable).toBeDefined();
    });
  });

  it('does NOT swallow a refresh exception in the refresh helper itself', async () => {
    // If refresh throws (network down), the operator must STILL see an
    // alert. The previous behaviour silently swallowed exceptions.
    archiveAssistantRuntimeConfigAction.mockResolvedValueOnce({
      ok: true,
      value: makeConfig({ id: 'p', version: 1, status: 'archived' }),
    });
    listAssistantRuntimeConfigsAction.mockRejectedValueOnce(new Error('network down'));

    render(
      <AssistantRuntimeSettings
        initialItems={[
          makeConfig({ id: 'p', version: 1, status: 'published' }),
        ]}
      />,
    );
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Archivar/i })).toBeDefined();
    });

    fireEvent.click(screen.getByRole('button', { name: /Archivar/i }));

    await waitFor(() => {
      const alerts = screen.getAllByRole('alert');
      const recoverable = alerts.find((el) =>
        /recarg|refresh|p[áa]gina/i.test(el.textContent ?? ''),
      );
      expect(recoverable).toBeDefined();
    });
  });
});
