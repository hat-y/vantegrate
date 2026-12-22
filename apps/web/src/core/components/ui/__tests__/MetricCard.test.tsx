// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { Bell } from 'lucide-react';
import MetricCard from '../MetricCard';

afterEach(cleanup);

describe('MetricCard', () => {
  it('is one link with label, value, hint and action when it has a destination', () => {
    render(<MetricCard label="Sin asignar" value="4" hint="Esperando agente" action="Ver" href="/x?view=unassigned" icon={Bell} />);
    const link = screen.getByRole('link', { name: /Sin asignar/ });
    expect(link.getAttribute('href')).toBe('/x?view=unassigned');
    expect(link.textContent).toBe('Sin asignar4Esperando agenteVer');
  });

  it('shows «—» for a number that is not known, never zero', () => {
    render(<MetricCard label="Con alertas" value={null} icon={Bell} />);
    expect(screen.getByRole('article', { name: 'Con alertas' }).textContent).toBe('Con alertas—');
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('shows what stands for the value when there is no access', () => {
    render(<MetricCard label="Monto procesado" value={<span>Sin acceso</span>} icon={Bell} testId="kpi-amount" />);
    expect(screen.getByTestId('kpi-amount').textContent).toBe('Sin acceso');
  });
});
