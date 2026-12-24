// @vitest-environment jsdom
// The panel is whole on screen, also from a button near the bottom of a phone.
import { createRef } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import FilterPanel from '../FilterPanel';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function open(buttonBottom: number) {
  vi.stubGlobal('innerWidth', 390);
  vi.stubGlobal('innerHeight', 844);
  const trigger = createRef<HTMLButtonElement | null>();
  const button = document.createElement('button');
  button.getBoundingClientRect = () => ({ bottom: buttonBottom, left: 20, right: 120 }) as DOMRect;
  (trigger as { current: HTMLButtonElement }).current = button;
  render(
    <FilterPanel
      fields={[]}
      criteria={[]}
      onChange={() => {}}
      logicMode="and"
      onLogicModeChange={() => {}}
      customLogic=""
      onCustomLogicChange={() => {}}
      logicEditorOpen={false}
      onLogicEditorOpen={() => {}}
      onLogicEditorClose={() => {}}
      onApply={() => {}}
      onClearAll={() => {}}
      onClose={() => {}}
      triggerRef={trigger}
    />,
  );
  const style = screen.getByRole('dialog', { name: 'Filtros' }).style;
  return { top: parseFloat(style.top), height: parseFloat(style.maxHeight) };
}

describe('where the filter panel opens', () => {
  it('under its button when there is room', () => {
    expect(open(100)).toEqual({ top: 108, height: 512 });
  });

  it('higher up, whole on screen, when there is not', () => {
    const { top, height } = open(735);
    expect(height).toBeGreaterThanOrEqual(400);
    expect(top).toBeGreaterThanOrEqual(12);
    expect(top + height).toBeLessThanOrEqual(832);
  });
});
