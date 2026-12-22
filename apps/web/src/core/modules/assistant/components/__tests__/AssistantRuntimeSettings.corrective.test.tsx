// @vitest-environment jsdom
//
// Corrective contracts added in the second TDD pass. These tests cover the
// defects the parent spot-check found and the existing tests did not assert:
//
//   (1) The component renders the server-provided initialItems immediately,
//       without calling listAssistantRuntimeConfigsAction on mount.
//   (2) Every structured assistant field is editable on draft rows.
//   (3) The Save patch sends the FULL nested assistantConfig (not just
//       templateMarkdown).
// (4) Non-draft rows present structured config read-only (no editable inputs).
//   (5) Preview, Chat Test, and Publish are disabled while dirty, with an
//       explicit "save first" recovery copy.
//   (6) Successful save is announced through an aria-live="polite" region.
//   (7) Failed backend actions leave the form open and recoverable.
//   (8) Lifecycle actions are guarded against double-submit / overlapping
//       in-flight requests.
//   (9) Discard restores BOTH templateMarkdown and the nested assistantConfig.
//  (10) Server actions use the canonical hasAdminClaims helper.
//
// These tests use a small wrapper that initializes the component with the
// server-provided initial envelope so the contract is the page boundary, not
// a mount-time client fetch.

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
// Fixtures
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
// (1) Server-provided initialItems render without re-fetching.
// ---------------------------------------------------------------------------

describe('AssistantRuntimeSettings — server-provided initial data', () => {
  it('renders initialItems on first paint and never calls list on mount', async () => {
    const items = [
      makeConfig({ id: 'cfg-1', version: 1, status: 'draft' }),
      makeConfig({ id: 'cfg-2', version: 2, status: 'draft' }),
    ];

    render(<AssistantRuntimeSettings initialItems={items} />);

    // Both versions appear on the very first render — no loading state.
    expect(screen.queryByText(/Cargando/i)).toBeNull();
    await waitFor(() => {
      expect(screen.getByText(/v1/i)).toBeDefined();
      expect(screen.getByText(/v2/i)).toBeDefined();
    });
    // The component MUST NOT call the list action on mount; the page already did.
    expect(listAssistantRuntimeConfigsAction).not.toHaveBeenCalled();
  });

  it('renders a recoverable error when initialError is provided', async () => {
    render(
      <AssistantRuntimeSettings
        initialError={{
          message: 'El backend no responde.',
          code: 'BACKEND_UNAVAILABLE',
        }}
      />,
    );

    // No list action call.
    expect(listAssistantRuntimeConfigsAction).not.toHaveBeenCalled();
    await waitFor(() => {
      const alert = screen.getByRole('alert');
      expect(alert.textContent).toContain('El backend no responde');
      // Technical codes are never shown to the person using the page.
      expect(alert.textContent).not.toContain('BACKEND_UNAVAILABLE');
    });
  });

  it('does not call list on mount even when initialItems is empty', () => {
    render(<AssistantRuntimeSettings initialItems={[]} />);
    expect(listAssistantRuntimeConfigsAction).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// (2) Every structured field is editable on drafts.
// ---------------------------------------------------------------------------

describe('AssistantRuntimeSettings — structured fields are editable on drafts', () => {
  it('renders identity.name and identity.role inputs on a draft row', async () => {
    render(
      <AssistantRuntimeSettings
        initialItems={[makeConfig({ status: 'draft' })]}
      />,
    );
    await waitFor(() => {
      expect(screen.getByLabelText(/Nombre del agente/i)).toBeDefined();
      expect(screen.getByLabelText(/Rol del agente/i)).toBeDefined();
    });
  });

  it('renders every communication.* field on a draft row', async () => {
    render(
      <AssistantRuntimeSettings
        initialItems={[makeConfig({ status: 'draft' })]}
      />,
    );
    await waitFor(() => {
      expect(screen.getByLabelText(/Idioma/i)).toBeDefined();
      expect(screen.getByLabelText(/Estilo y tono base/i)).toBeDefined();
      expect(screen.getByLabelText(/Estilo regional/i)).toBeDefined();
      expect(screen.getByLabelText(/Nivel técnico/i)).toBeDefined();
      expect(screen.getAllByText('Amable').length).toBeGreaterThan(0);
    });
  });

  it('renders conversation.askNamePolicy on a draft row', async () => {
    render(
      <AssistantRuntimeSettings
        initialItems={[makeConfig({ status: 'draft' })]}
      />,
    );
    await waitFor(() => {
      expect(screen.getByLabelText(/Pedir nombre/i)).toBeDefined();
    });
  });

  it('renders commercial.primaryCta on a draft row', async () => {
    render(
      <AssistantRuntimeSettings
        initialItems={[makeConfig({ status: 'draft' })]}
      />,
    );
    await waitFor(() => {
      expect(screen.getByLabelText(/Llamada a la acción/i)).toBeDefined();
    });
  });

  it('does NOT render model / temperature / top-p fields on a draft row', async () => {
    render(
      <AssistantRuntimeSettings
        initialItems={[makeConfig({ status: 'draft' })]}
      />,
    );
    await waitFor(() => {
      expect(screen.getByLabelText(/Nombre del agente/i)).toBeDefined();
    });
    // The contract bans model picker / temperature / top-p. None of those
    // labels can exist in the rendered form.
    expect(screen.queryByLabelText(/^Modelo$/i)).toBeNull();
    expect(screen.queryByLabelText(/Temperatura/i)).toBeNull();
    expect(screen.queryByLabelText(/top-p|topP/i)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// (3) Save patch sends the FULL nested assistantConfig (not just template).
// ---------------------------------------------------------------------------

describe('AssistantRuntimeSettings — Save sends the full nested config', () => {
  it('patches with the full assistantConfig when ONLY a structured field changes', async () => {
    render(
      <AssistantRuntimeSettings
        initialItems={[makeConfig({ status: 'draft' })]}
      />,
    );
    await waitFor(() => {
      expect(screen.getByLabelText(/Nombre del agente/i)).toBeDefined();
    });

    fireEvent.change(screen.getByLabelText(/Nombre del agente/i), {
      target: { value: 'Bravik 2' },
    });

    const save = await screen.findByRole('button', { name: /Guardar borrador/i });
    await waitFor(() => {
      expect((save as HTMLButtonElement).disabled).toBe(false);
    });

    patchAssistantRuntimeConfigAction.mockResolvedValueOnce({
      ok: true,
      value: makeConfig({
        status: 'draft',
        assistantConfig: {
          ...makeConfig().assistantConfig,
          identity: { name: 'Bravik 2', role: 'Asistente comercial' },
        },
      }),
    });

    fireEvent.click(save);

    await waitFor(() => {
      expect(patchAssistantRuntimeConfigAction).toHaveBeenCalledWith(
        expect.objectContaining({
          id: 'cfg-1',
          templateMarkdown: expect.any(String),
          assistantConfig: expect.objectContaining({
            identity: expect.objectContaining({ name: 'Bravik 2' }),
            communication: expect.objectContaining({
              language: 'es-AR',
              formality: 'cercano-profesional',
            }),
            conversation: expect.objectContaining({
              askNamePolicy: 'once_if_unknown',
            }),
            commercial: expect.objectContaining({
              primaryCta: 'Conocé nuestros planes',
            }),
          }),
        }),
      );
    });
  });

  it('patches when only the template changes (regression)', async () => {
    render(
      <AssistantRuntimeSettings
        initialItems={[
          makeConfig({ status: 'draft', templateMarkdown: 'A' }),
        ]}
      />,
    );
    await waitFor(() => {
      expect(screen.getByLabelText(/Prompt del sistema/i)).toBeDefined();
    });
    fireEvent.change(screen.getByLabelText(/Prompt del sistema/i), {
      target: { value: 'B' },
    });
    const save = screen.getByRole('button', { name: /Guardar borrador/i });
    await waitFor(() => {
      expect((save as HTMLButtonElement).disabled).toBe(false);
    });
    patchAssistantRuntimeConfigAction.mockResolvedValueOnce({
      ok: true,
      value: makeConfig({ status: 'draft', templateMarkdown: 'B' }),
    });
    fireEvent.click(save);
    await waitFor(() => {
      expect(patchAssistantRuntimeConfigAction).toHaveBeenCalledWith(
        expect.objectContaining({
          id: 'cfg-1',
          templateMarkdown: 'B',
          assistantConfig: expect.objectContaining({
            identity: expect.objectContaining({ name: 'Bravik' }),
          }),
        }),
      );
    });
  });
});

// ---------------------------------------------------------------------------
// (4) Non-drafts present structured config read-only.
// ---------------------------------------------------------------------------

describe('AssistantRuntimeSettings — non-draft rows are read-only', () => {
  it('renders NO editable inputs for identity / communication / etc on a published row', async () => {
    render(
      <AssistantRuntimeSettings
        initialItems={[makeConfig({ status: 'published' })]}
      />,
    );
    await waitFor(() => {
      // No Save button on a published row.
      expect(screen.queryByRole('button', { name: /Guardar borrador/i })).toBeNull();
    });
    // No editable inputs for the structured fields.
    expect(screen.queryByLabelText(/Nombre del agente/i)).toBeNull();
    expect(screen.queryByLabelText(/Idioma/i)).toBeNull();
    expect(screen.queryByLabelText(/Pedir nombre/i)).toBeNull();
    expect(screen.queryByLabelText(/Llamada a la acción/i)).toBeNull();
    // No editable template textarea either.
    expect(screen.queryByLabelText(/Prompt del sistema/i)).toBeNull();
  });

  it('shows the structured config values verbatim on a published row', async () => {
    render(
      <AssistantRuntimeSettings
        initialItems={[makeConfig({ status: 'published' })]}
      />,
    );
    await waitFor(() => {
      // Identity name appears verbatim as the detail header.
      expect(screen.getAllByText(/Bravik/).length).toBeGreaterThan(0);
    });
    // CTA appears as read-only text in the structured section.
    expect(screen.getAllByText(/Conocé nuestros planes/).length).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// (5) Preview / Chat Test / Publish disabled while dirty with recovery copy.
// ---------------------------------------------------------------------------

describe('AssistantRuntimeSettings — preview / chat / publish disabled while dirty', () => {
  it('disables Vista previa + Probar en chat while the form is dirty', async () => {
    render(
      <AssistantRuntimeSettings
        initialItems={[makeConfig({ status: 'draft' })]}
      />,
    );
    await waitFor(() => {
      expect(screen.getByLabelText(/Nombre del agente/i)).toBeDefined();
    });
    // Clean state: buttons enabled.
    const preview = screen.getByRole('button', { name: /Vista previa/i });
    const chat = screen.getByRole('button', { name: /^Probar en chat$/i });
    expect((preview as HTMLButtonElement).disabled).toBe(false);
    expect((chat as HTMLButtonElement).disabled).toBe(false);

    // Make it dirty.
    fireEvent.change(screen.getByLabelText(/Nombre del agente/i), {
      target: { value: 'Bravik 2' },
    });

    await waitFor(() => {
      expect((preview as HTMLButtonElement).disabled).toBe(true);
      expect((chat as HTMLButtonElement).disabled).toBe(true);
    });

    // Recovery copy is rendered for the operator.
    const dirtyHint = screen.getAllByText(/guardá los cambios|guarda primero/i);
    expect(dirtyHint.length).toBeGreaterThan(0);
  });

  it('disables Publicar while the form is dirty and shows save-first guidance', async () => {
    render(
      <AssistantRuntimeSettings
        initialItems={[makeConfig({ status: 'draft' })]}
      />,
    );
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Publicar/i })).toBeDefined();
    });
    const publish = screen.getByRole('button', { name: /Publicar/i });
    expect((publish as HTMLButtonElement).disabled).toBe(false);

    fireEvent.change(screen.getByLabelText(/Nombre del agente/i), {
      target: { value: 'Bravik 2' },
    });

    await waitFor(() => {
      expect((publish as HTMLButtonElement).disabled).toBe(true);
    });

    expect(publish.getAttribute('title') ?? '').toMatch(
      /guardá|guarda primero/i,
    );
  });

  it('re-enables Preview / Chat / Publish after Save or Discard', async () => {
    render(
      <AssistantRuntimeSettings
        initialItems={[makeConfig({ status: 'draft' })]}
      />,
    );
    await waitFor(() => {
      expect(screen.getByLabelText(/Nombre del agente/i)).toBeDefined();
    });
    fireEvent.change(screen.getByLabelText(/Nombre del agente/i), {
      target: { value: 'Bravik 2' },
    });
    await waitFor(() => {
      expect(
        (screen.getByRole('button', { name: /Vista previa/i }) as HTMLButtonElement)
          .disabled,
      ).toBe(true);
    });

    fireEvent.click(screen.getByRole('button', { name: /Descartar cambios/i }));

    await waitFor(() => {
      expect(
        (screen.getByRole('button', { name: /Vista previa/i }) as HTMLButtonElement)
          .disabled,
      ).toBe(false);
      expect(
        (screen.getByRole('button', { name: /^Probar en chat$/i }) as HTMLButtonElement)
          .disabled,
      ).toBe(false);
      expect(
        (screen.getByRole('button', { name: /Publicar/i }) as HTMLButtonElement)
          .disabled,
      ).toBe(false);
    });
  });
});

// ---------------------------------------------------------------------------
// (6) Save success is announced via aria-live.
// ---------------------------------------------------------------------------

describe('AssistantRuntimeSettings — aria-live success announcement', () => {
  it('renders a polite live region announcing the save success', async () => {
    render(
      <AssistantRuntimeSettings
        initialItems={[makeConfig({ status: 'draft', templateMarkdown: 'A' })]}
      />,
    );
    await waitFor(() => {
      expect(screen.getByLabelText(/Prompt del sistema/i)).toBeDefined();
    });
    fireEvent.change(screen.getByLabelText(/Prompt del sistema/i), {
      target: { value: 'B' },
    });
    patchAssistantRuntimeConfigAction.mockResolvedValueOnce({
      ok: true,
      value: makeConfig({ status: 'draft', templateMarkdown: 'B' }),
    });
    fireEvent.click(screen.getByRole('button', { name: /Guardar borrador/i }));

    // After save, an aria-live=polite region should announce success.
    await waitFor(() => {
      const live = screen.getByRole('status');
      expect(live.textContent).toMatch(/guardado|cambios guardados/i);
    });
  });
});

// ---------------------------------------------------------------------------
// (7) Failed backend action leaves the form open and recoverable.
// ---------------------------------------------------------------------------

describe('AssistantRuntimeSettings — failed backend action is recoverable', () => {
  it('shows an alert + keeps dirty state so the operator can retry', async () => {
    render(
      <AssistantRuntimeSettings
        initialItems={[makeConfig({ status: 'draft', templateMarkdown: 'A' })]}
      />,
    );
    await waitFor(() => {
      expect(screen.getByLabelText(/Prompt del sistema/i)).toBeDefined();
    });
    fireEvent.change(screen.getByLabelText(/Prompt del sistema/i), {
      target: { value: 'B' },
    });
    patchAssistantRuntimeConfigAction.mockResolvedValueOnce({
      ok: false,
      error: 'Error de validación',
      code: 'VALIDATION_ERROR',
    });
    fireEvent.click(screen.getByRole('button', { name: /Guardar borrador/i }));
    await waitFor(() => {
      const alert = screen.getByRole('alert');
      expect(alert.textContent).toContain('Error de validación');
      expect(alert.textContent).not.toContain('VALIDATION_ERROR');
    });
    // The textarea still contains the unsaved change.
    expect(
      (screen.getByLabelText(/Prompt del sistema/i) as HTMLTextAreaElement).value,
    ).toBe('B');
    // Save is re-enabled so the operator can retry.
    await waitFor(() => {
      expect(
        (screen.getByRole('button', { name: /Guardar borrador/i }) as HTMLButtonElement)
          .disabled,
      ).toBe(false);
    });
  });
});

// ---------------------------------------------------------------------------
// (8) Lifecycle actions are guarded against double-submit.
// ---------------------------------------------------------------------------

describe('AssistantRuntimeSettings — lifecycle action guard', () => {
  it('disables Publicar / Archivar / Duplicar while a lifecycle action is pending', async () => {
    let resolvePublish!: (v: { ok: boolean; value: unknown }) => void;
    publishAssistantRuntimeConfigAction.mockReturnValueOnce(
      new Promise((resolve) => {
        resolvePublish = resolve;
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
    // Select the published row so we can confirm Archivar + Duplicar guards too.
    await waitFor(() => {
      expect(screen.getByText(/v2/i)).toBeDefined();
    });
    // Switch to the published row.
    fireEvent.click(screen.getByRole('button', { name: /v1/i }));

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Archivar/i })).toBeDefined();
    });

    const archive = screen.getByRole('button', { name: /Archivar/i });
    archiveAssistantRuntimeConfigAction.mockReturnValueOnce(
      new Promise(() => {
        /* never resolves until the test ends */
      }),
    );

    fireEvent.click(archive);

    // While pending, Archivar + Duplicar must be disabled to block re-entry.
    await waitFor(() => {
      expect((archive as HTMLButtonElement).disabled).toBe(true);
    });
    expect(
      (screen.getByRole('button', { name: /Duplicar/i }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);

    // Resolve the pending action to clean up the test.
    resolvePublish({
      ok: true,
      value: { configId: 'p', previousPublishedId: null, status: 'published' },
    });
  });
});

// ---------------------------------------------------------------------------
// (9) Discard restores BOTH templateMarkdown and structured config.
// ---------------------------------------------------------------------------

describe('AssistantRuntimeSettings — Discard restores everything', () => {
  it('restores identity.name after Discard', async () => {
    render(
      <AssistantRuntimeSettings
        initialItems={[makeConfig({ status: 'draft' })]}
      />,
    );
    await waitFor(() => {
      expect(screen.getByLabelText(/Nombre del agente/i)).toBeDefined();
    });
    fireEvent.change(screen.getByLabelText(/Nombre del agente/i), {
      target: { value: 'Bravik X' },
    });
    fireEvent.change(screen.getByLabelText(/Rol del agente/i), {
      target: { value: 'Otro rol' },
    });
    fireEvent.change(screen.getByLabelText(/Llamada a la acción/i), {
      target: { value: 'CTA temporal' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Descartar cambios/i }));
    await waitFor(() => {
      expect(
        (screen.getByLabelText(/Nombre del agente/i) as HTMLInputElement).value,
      ).toBe('Bravik');
      expect(
        (screen.getByLabelText(/Rol del agente/i) as HTMLInputElement).value,
      ).toBe('Asistente comercial');
      expect(
        (screen.getByLabelText(/Llamada a la acción/i) as HTMLInputElement).value,
      ).toBe('Conocé nuestros planes');
    });
  });
});
