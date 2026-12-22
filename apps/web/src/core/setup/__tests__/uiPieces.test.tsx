// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import {
  SetupBoxRow,
  SetupColumns,
  SetupPanel,
  SetupPanelStat,
  SetupRadio,
  SetupSection,
  setupInput,
} from '../components/ui';

afterEach(cleanup);

describe('Setup pieces', () => {
  it('marks the navy panel, names it by its headline and keeps its figures', () => {
    render(
      <SetupPanel id="p" title="US$ 1 de US$ 2" subtitle="Gastado hoy" status="Dentro">
        <SetupPanelStat label="Quedan" value="US$ 1" hint="Para 3 días" />
      </SetupPanel>,
    );
    const panel = screen.getByRole('region', { name: 'US$ 1 de US$ 2' });
    expect(panel.getAttribute('data-setup-panel')).toBe('navy');
    expect(panel.textContent).toContain('Gastado hoy');
    expect(panel.textContent).toContain('Dentro');
    expect(screen.getByText('Quedan').parentElement?.textContent).toBe('US$ 1QuedanPara 3 días');
  });

  it.each(['card', 'split'] as const)('marks the white box of a %s section and names the section', (layout) => {
    render(
      <SetupSection id="s" layout={layout} title="Presupuesto" hint="Cada mes.">
        <p>contenido</p>
      </SetupSection>,
    );
    const section = screen.getByRole('region', { name: 'Presupuesto' });
    const box = section.matches('[data-setup-box]') ? section : section.querySelector('[data-setup-box]');
    expect(box?.textContent).toContain('contenido');
    // In a split section the title stays outside the box.
    expect(box?.contains(screen.getByRole('heading', { level: 2 }))).toBe(layout === 'card');
  });

  it('marks a row of equal-height boxes and keeps a right column apart', () => {
    render(
      <>
        <SetupBoxRow>uno</SetupBoxRow>
        <SetupColumns aside={<p>efecto</p>}>ajustes</SetupColumns>
      </>,
    );
    expect(screen.getByText('uno').hasAttribute('data-setup-row')).toBe(true);
    expect(screen.getByRole('complementary').textContent).toBe('efecto');
  });

  it('draws every radio option with its circle and reports the choice', () => {
    const onChange = vi.fn();
    render(<SetupRadio name="m" value="own" checked={false} onChange={onChange} label="Uno propio" hint="Solo acá" />);
    const radio = screen.getByRole('radio', { name: /Uno propio/ });
    expect(radio.className).not.toMatch(/sr-only|hidden|opacity-0|appearance-none/);
    fireEvent.click(radio);
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('gives selects their own arrow through the shared control class', () => {
    expect(setupInput.split(' ')).toContain('setup-select');
  });
});
