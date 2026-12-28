// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { ProposalCard } from '../ProposalCard';

afterEach(cleanup);

const long = 'Referencia_interna_del_proveedor_sin_un_solo_espacio_para_cortar';

describe('the card of a load', () => {
  it('shows the columns left out, those assigned and the notice of products without a code', () => {
    render(
      <ProposalCard
        card={{
          subject: 'Productos',
          notices: ['2 productos vienen sin código (SKU): se buscan por nombre.'],
          fields: [
            { name: 'Columnas que no se cargan', value: `Obs., ${long}` },
            { name: 'Columnas que asignaste', value: 'Ref. interna → SKU' },
          ],
        }}
      />,
    );
    expect(screen.getByText('Columnas que no se cargan').tagName).toBe('DT');
    expect(screen.getByText(`Obs., ${long}`).tagName).toBe('DD');
    expect(screen.getByText('Ref. interna → SKU')).toBeTruthy();
    expect(screen.getByRole('note').textContent).toContain('sin código');
  });

  it('breaks a title without spaces instead of widening a phone', () => {
    const css = readFileSync(join(__dirname, '..', 'vantios.css'), 'utf8');
    const rule = css.match(/\.vantios-card-fields dt,\s*\.vantios-card-fields dd\s*\{([^}]*)\}/);
    expect(rule?.[1]).toContain('overflow-wrap: anywhere');
    expect(rule?.[1]).toContain('min-width: 0');
  });
});
