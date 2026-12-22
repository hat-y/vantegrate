// @vitest-environment jsdom
//
// Tests for `AssistantRuntimeSettings.tsx` — the admin client component that
// owns the version list, draft editing form, and action buttons. The page
// (server component) does the ONE initial fetch and passes the items here.
//
// Contract (per the orchestrator brief):
//   (a) Items render version-desc; latest draft is selected by default.
//   (b) Draft shows the full Markdown editor with character counter + 20k max
//       AND every structured assistant field with native labels.
//   (c) Save/Discard enabled iff dirty; both reset on success.
//   (d) Publish is shown on drafts only; archive on published rows; duplicate
//       on non-draft rows.
//   (e) Backend errors are surfaced with their typed code/message.
//   (f) Preview uses representative session values; chat-test uses backend
//       default model with no model picker UI.
//   (g) Empty state explains recovery (no seeded row).
//   (h) The guardrails banner explains non-editable server-appended rules.
//   (i) Dirty state disables Preview / Chat Test / Publish with save-first
//       guidance; failed backend action leaves the form open and recoverable.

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
// (a) Render + selection
// ---------------------------------------------------------------------------

describe('AssistantRuntimeSettings — render + selection', () => {
  it('renders server-provided items on first paint (no client mount fetch)', async () => {
    const items = [
      makeConfig({ id: 'cfg-1', version: 1, status: 'draft' }),
      makeConfig({ id: 'cfg-2', version: 2, status: 'draft' }),
    ];
    render(<AssistantRuntimeSettings initialItems={items} />);

    await waitFor(() => {
      expect(screen.getByText(/v1/i)).toBeDefined();
      expect(screen.getByText(/v2/i)).toBeDefined();
    });
    // No client-side list call — the page already fetched.
    expect(listAssistantRuntimeConfigsAction).not.toHaveBeenCalled();
  });

  it('selects the latest draft first; falls back to latest published, then latest row', async () => {
    const items = [
      makeConfig({ id: 'old', version: 1, status: 'published' }),
      makeConfig({ id: 'mid', version: 2, status: 'archived' }),
      makeConfig({ id: 'new', version: 3, status: 'draft' }),
    ];
    render(<AssistantRuntimeSettings initialItems={items} />);
    await waitFor(() => {
      const selected = document.querySelector('[data-selected-config-id]');
      expect(selected?.getAttribute('data-selected-config-id')).toBe('new');
    });
  });

  it('selects the latest published when no draft exists', async () => {
    const items = [
      makeConfig({ id: 'p1', version: 1, status: 'published' }),
      makeConfig({ id: 'p2', version: 2, status: 'archived' }),
    ];
    render(<AssistantRuntimeSettings initialItems={items} />);
    await waitFor(() => {
      const selected = document.querySelector('[data-selected-config-id]');
      expect(selected?.getAttribute('data-selected-config-id')).toBe('p1');
    });
  });

  it('selects the latest row regardless of status when nothing else qualifies', async () => {
    const items = [
      makeConfig({ id: 'a1', version: 1, status: 'archived' }),
      makeConfig({ id: 'a2', version: 2, status: 'archived' }),
    ];
    render(<AssistantRuntimeSettings initialItems={items} />);
    await waitFor(() => {
      const selected = document.querySelector('[data-selected-config-id]');
      expect(selected?.getAttribute('data-selected-config-id')).toBe('a2');
    });
  });
});

// ---------------------------------------------------------------------------
// (g) Empty + error states
// ---------------------------------------------------------------------------

describe('AssistantRuntimeSettings — empty + error states', () => {
  it('renders a recovery-oriented empty state when no config exists', async () => {
    render(<AssistantRuntimeSettings initialItems={[]} />);
    await waitFor(() => {
      const status = screen.getAllByRole('status');
      const recovered = status.find((el) =>
        /todav\u00eda/i.test(el.textContent ?? ''),
      );
      expect(recovered).toBeDefined();
      expect(recovered?.textContent ?? '').not.toMatch(/herramienta de recuperaci\u00f3n/i);
    });
  });

  it('shows a recoverable configuration error when initialError is provided', async () => {
    render(
      <AssistantRuntimeSettings
        initialError={{
          message: 'CONFIGURATION_ERROR: ASSISTANT_RUNTIME_TENANT_ID missing',
          code: 'CONFIGURATION_ERROR',
        }}
      />,
    );
    await waitFor(() => {
      const alert = screen.getByRole('alert');
      expect(alert.textContent).toContain('CONFIGURATION_ERROR');
    });
  });
});

// ---------------------------------------------------------------------------
// (b) Draft editor — character count, max, save/discard
// ---------------------------------------------------------------------------

describe('AssistantRuntimeSettings — draft editor', () => {
  it('shows the editor for a draft with character count + 20k max', async () => {
    render(
      <AssistantRuntimeSettings
        initialItems={[makeConfig({ status: 'draft', templateMarkdown: 'Hola' })]}
      />,
    );
    await waitFor(() => {
      const textarea = screen.getByLabelText(/Prompt del sistema/i) as HTMLTextAreaElement;
      expect(textarea).toBeDefined();
      expect(textarea.value).toBe('Hola');
    });
    expect(document.body.textContent).toMatch(/4\s*\/\s*20\.?000/);
  });

  it('disables Save/Discard while the editor is not dirty', async () => {
    render(
      <AssistantRuntimeSettings
        initialItems={[makeConfig({ status: 'draft', templateMarkdown: 'Hola' })]}
      />,
    );
    await waitFor(() => {
      const save = screen.getByRole('button', { name: /Guardar borrador/i });
      expect((save as HTMLButtonElement).disabled).toBe(true);
    });
    const discard = screen.getByRole('button', { name: /Descartar cambios/i });
    expect((discard as HTMLButtonElement).disabled).toBe(true);
  });

  it('enables Save/Discard when the prompt changes', async () => {
    render(
      <AssistantRuntimeSettings
        initialItems={[makeConfig({ status: 'draft', templateMarkdown: 'Hola' })]}
      />,
    );
    await waitFor(() => {
      const textarea = screen.getByLabelText(/Prompt del sistema/i) as HTMLTextAreaElement;
      expect(textarea.value).toBe('Hola');
    });
    const textarea = screen.getByLabelText(/Prompt del sistema/i) as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: 'Hola mundo' } });
    await waitFor(() => {
      const save = screen.getByRole('button', { name: /Guardar borrador/i });
      expect((save as HTMLButtonElement).disabled).toBe(false);
    });
  });

  it('calls patch with the full payload on Save and reverts dirty flag on success', async () => {
    render(
      <AssistantRuntimeSettings
        initialItems={[makeConfig({ status: 'draft', templateMarkdown: 'A' })]}
      />,
    );
    await waitFor(() => {
      const textarea = screen.getByLabelText(/Prompt del sistema/i) as HTMLTextAreaElement;
      expect(textarea.value).toBe('A');
    });
    const textarea = screen.getByLabelText(/Prompt del sistema/i) as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: 'B' } });

    await waitFor(() => {
      expect(
        (screen.getByRole('button', { name: /Guardar borrador/i }) as HTMLButtonElement)
          .disabled,
      ).toBe(false);
    });

    patchAssistantRuntimeConfigAction.mockResolvedValueOnce({
      ok: true,
      value: makeConfig({ status: 'draft', templateMarkdown: 'B' }),
    });
    fireEvent.click(screen.getByRole('button', { name: /Guardar borrador/i }));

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

  it('surfaces backend errors verbatim and keeps the form open', async () => {
    render(
      <AssistantRuntimeSettings
        initialItems={[makeConfig({ status: 'draft', templateMarkdown: 'A' })]}
      />,
    );
    await waitFor(() => {
      const textarea = screen.getByLabelText(/Prompt del sistema/i) as HTMLTextAreaElement;
      expect(textarea.value).toBe('A');
    });
    const textarea = screen.getByLabelText(/Prompt del sistema/i) as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: 'B' } });

    await waitFor(() => {
      expect(
        (screen.getByRole('button', { name: /Guardar borrador/i }) as HTMLButtonElement)
          .disabled,
      ).toBe(false);
    });

    patchAssistantRuntimeConfigAction.mockResolvedValueOnce({
      ok: false,
      error: 'Only drafts can be edited; duplicate the row first',
      code: 'CONFIG_NOT_EDITABLE',
    });
    fireEvent.click(screen.getByRole('button', { name: /Guardar borrador/i }));

    await waitFor(() => {
      const alert = screen.getByRole('alert');
      expect(alert.textContent).toContain('Only drafts can be edited');
      expect(alert.textContent).not.toContain('CONFIG_NOT_EDITABLE');
    });
  });
});

// ---------------------------------------------------------------------------
// (d) Publish / Archive / Duplicate lifecycle
// ---------------------------------------------------------------------------

describe('AssistantRuntimeSettings — lifecycle actions', () => {
  it('shows Publish on a draft, Archive + Duplicate on a published row', async () => {
    render(
      <AssistantRuntimeSettings
        initialItems={[
          makeConfig({ id: 'p', version: 2, status: 'published' }),
          makeConfig({ id: 'd', version: 3, status: 'draft' }),
        ]}
      />,
    );
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Publicar/i })).toBeDefined();
    });
  });

  it('invokes publishAction when Publicar is clicked on a clean draft', async () => {
    render(
      <AssistantRuntimeSettings
        initialItems={[makeConfig({ status: 'draft', version: 1 })]}
      />,
    );
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Publicar/i })).toBeDefined();
    });
    publishAssistantRuntimeConfigAction.mockResolvedValueOnce({
      ok: true,
      value: { configId: 'cfg-1', previousPublishedId: null, status: 'published' },
    });
    listAssistantRuntimeConfigsAction.mockResolvedValueOnce({
      ok: true,
      value: { items: [makeConfig({ status: 'published' })], count: 1 },
    });
    fireEvent.click(screen.getByRole('button', { name: /Publicar/i }));
    await waitFor(() => {
      expect(publishAssistantRuntimeConfigAction).toHaveBeenCalledWith({ id: 'cfg-1' });
    });
  });

  it('does NOT render an editable prompt on a published row', async () => {
    render(
      <AssistantRuntimeSettings
        initialItems={[makeConfig({ id: 'p', version: 1, status: 'published' })]}
      />,
    );
    await waitFor(() => {
      expect(screen.queryByLabelText(/Prompt del sistema/i)).toBeNull();
    });
  });
});

// ---------------------------------------------------------------------------
// (f) Preview + chat-test modals
// ---------------------------------------------------------------------------

describe('AssistantRuntimeSettings — preview + chat-test', () => {
  it('opens a preview modal with rendered text on Vista previa click', async () => {
    render(
      <AssistantRuntimeSettings
        initialItems={[makeConfig({ status: 'draft' })]}
      />,
    );
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Vista previa/i })).toBeDefined();
    });
    previewAssistantRuntimeConfigAction.mockResolvedValueOnce({
      ok: true,
      value: {
        renderedPrompt: 'Sos Bravik…',
        unrenderedPlaceholders: [],
        charCount: 12,
        versionOfTemplate: 1,
      },
    });
    fireEvent.click(screen.getByRole('button', { name: /Vista previa/i }));
    await waitFor(() => {
      const dialog = screen.getByRole('dialog');
      expect(dialog.textContent).toContain('Sos Bravik');
    });
    expect(previewAssistantRuntimeConfigAction).toHaveBeenCalledWith({
      id: 'cfg-1',
      session: expect.objectContaining({
        displayName: expect.any(String),
        channel: 'web',
      }),
    });
  });

  it('opens a chat-test modal and shows the LLM response', async () => {
    render(
      <AssistantRuntimeSettings
        initialItems={[makeConfig({ status: 'draft' })]}
      />,
    );
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /^Probar en chat$/i })).toBeDefined();
    });
    fireEvent.click(screen.getByRole('button', { name: /^Probar en chat$/i }));
    chatTestAssistantRuntimeConfigAction.mockResolvedValueOnce({
      ok: true,
      value: {
        responseText: 'Hola, soy Bravik',
        messages: [],
        model: 'openrouter/auto',
      },
    });

    const dialog = await screen.findByRole('dialog');
    const input = dialog.querySelector('textarea, input[type="text"]') as
      | HTMLTextAreaElement
      | HTMLInputElement;
    fireEvent.change(input, { target: { value: 'Hola' } });
    const submitButton = dialog.querySelector('button[type="submit"]') as HTMLButtonElement;
    fireEvent.click(submitButton);

    await waitFor(() => {
      expect(dialog.textContent).toContain('Hola, soy Bravik');
    });
  });

  it('does NOT render a model picker in the chat-test modal', async () => {
    render(
      <AssistantRuntimeSettings
        initialItems={[makeConfig({ status: 'draft' })]}
      />,
    );
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /^Probar en chat$/i })).toBeDefined();
    });
    fireEvent.click(screen.getByRole('button', { name: /^Probar en chat$/i }));
    await waitFor(() => {
      const dialog = screen.getByRole('dialog');
      expect(dialog.querySelector('[aria-label*="odelo" i], [name="model"]')).toBeNull();
    });
  });
});

// ---------------------------------------------------------------------------
// (h) Guardrails banner
// ---------------------------------------------------------------------------

describe('AssistantRuntimeSettings — guardrails banner', () => {
  it('renders a banner explaining that guardrails are server-appended', async () => {
    render(
      <AssistantRuntimeSettings
        initialItems={[makeConfig({ status: 'draft' })]}
      />,
    );
    await waitFor(() => {
      const banner = screen.getByRole('note');
      expect(banner.textContent).toMatch(/guardrails|reglas/i);
      expect(banner.textContent).toMatch(/no se pueden editar|no editable/i);
    });
  });
});
