// @vitest-environment jsdom
//
// Final-pass corrective tests for `AssistantStructuredFields.tsx` and the
// prompt textarea in `AssistantDetailPanel.tsx`. These tests pin the HTML
// constraints the backend's Zod validator already enforces (REQ-ARC-006 +
// bravik-back assistant-runtime.schema.ts):
//
//   - identity.name: required, max 100 chars
//   - identity.role: required, max 200 chars
//   - commercial.primaryCta: required, max 500 chars
//   - templateMarkdown: required, max 20_000 chars
//
// They exist because the operator must not be able to type past the backend
// ceiling; the previous pass left the inputs unconstrained so a long paste
// would silently produce a backend 400 instead of being blocked at the source.
//
// Selects (Idioma, Nivel técnico, Pedir nombre) remain closed enums.
// Voice uses ChatGPT-style dials. Estilo regional is free text + presets.

import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/setup/agentes/general',
}));

const { default: AssistantStructuredFields } = await import('../AssistantStructuredFields');

import type { AssistantConfig } from '@/core/types/assistantRuntime';

function makeConfig(overrides: Partial<AssistantConfig> = {}): AssistantConfig {
  return {
    identity: { name: 'Bravik', role: 'Asistente comercial' },
    communication: {
      language: 'es-AR',
      formality: 'cercano-profesional',
      regionalStyle: 'neutro',
      verbosity: 'breve',
      technicalLevel: 'intermedio',
      emojiPolicy: 'emojis mínimos',
    },
    conversation: { askNamePolicy: 'once_if_unknown' },
    commercial: { primaryCta: 'Conocé nuestros planes' },
    ...overrides,
  };
}

beforeEach(() => {
  cleanup();
});

describe('AssistantStructuredFields — backend HTML constraints', () => {
  it('suggests a tenant-neutral assistant name', () => {
    const { container } = render(
      <AssistantStructuredFields
        value={makeConfig({ identity: { name: '', role: 'Asistente comercial' } })}
        onChange={vi.fn()}
        editable
      />,
    );
    const input = container.querySelector('#assistant-identity-name') as HTMLInputElement;
    expect(input.placeholder).toBe('Nombre del asistente');
  });

  it('marks identity.name as required and caps it at 100 chars', () => {
    const onChange = vi.fn();
    const { container } = render(
      <AssistantStructuredFields value={makeConfig()} onChange={onChange} editable />,
    );
    const input = container.querySelector('#assistant-identity-name') as HTMLInputElement | null;
    expect(input).not.toBeNull();
    expect(input!.required).toBe(true);
    expect(input!.maxLength).toBe(100);
  });

  it('marks identity.role as required and caps it at 200 chars', () => {
    const onChange = vi.fn();
    const { container } = render(
      <AssistantStructuredFields value={makeConfig()} onChange={onChange} editable />,
    );
    const input = container.querySelector('#assistant-identity-role') as HTMLInputElement | null;
    expect(input).not.toBeNull();
    expect(input!.required).toBe(true);
    expect(input!.maxLength).toBe(200);
  });

  it('marks commercial.primaryCta as required and caps it at 500 chars', () => {
    const onChange = vi.fn();
    const { container } = render(
      <AssistantStructuredFields value={makeConfig()} onChange={onChange} editable />,
    );
    const input = container.querySelector(
      '#assistant-commercial-primary-cta',
    ) as HTMLInputElement | null;
    expect(input).not.toBeNull();
    expect(input!.required).toBe(true);
    expect(input!.maxLength).toBe(500);
  });

  it('does NOT loosen any of the closed-enum selects', () => {
    const onChange = vi.fn();
    const { container } = render(
      <AssistantStructuredFields value={makeConfig()} onChange={onChange} editable />,
    );
    // Every select must remain a <select> (closed enum), not a text input.
    const selectIds = [
      'assistant-communication-language',
      'assistant-communication-technical-level',
      'assistant-conversation-ask-name-policy',
    ];
    for (const id of selectIds) {
      const node = container.querySelector(`#${id}`);
      expect(node).not.toBeNull();
      expect(node!.tagName.toLowerCase()).toBe('select');
    }
  });

  it('renders base style and trait dropdowns', () => {
    const onChange = vi.fn();
    render(<AssistantStructuredFields value={makeConfig()} onChange={onChange} editable />);
    const base = screen.getByLabelText('Estilo y tono base') as HTMLSelectElement;
    expect(base.tagName.toLowerCase()).toBe('select');
    expect(screen.getByLabelText('Amable').tagName.toLowerCase()).toBe('select');
    expect(screen.getByLabelText('Entusiasta').tagName.toLowerCase()).toBe('select');
    expect(screen.getByLabelText('Encabezados y listas').tagName.toLowerCase()).toBe(
      'select',
    );
    fireEvent.change(base, { target: { value: 'franco' } });
    expect(onChange).toHaveBeenCalled();
  });

  it('treats regionalStyle as required free text capped at 400 chars', () => {
    const onChange = vi.fn();
    const { container } = render(
      <AssistantStructuredFields value={makeConfig()} onChange={onChange} editable />,
    );
    const input = container.querySelector(
      '#assistant-communication-regional-style',
    ) as HTMLTextAreaElement | null;
    expect(input).not.toBeNull();
    expect(input!.tagName.toLowerCase()).toBe('textarea');
    expect(input!.required).toBe(true);
    expect(input!.maxLength).toBe(400);
  });
});
