// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen } from '@testing-library/react';
import { render } from '@testing-library/react';
import DemoChatDock from '../DemoChatDock';

vi.mock('next/navigation', () => ({
  usePathname: () => '/arconte/estadisticas',
}));

afterEach(cleanup);

describe('chat dock', () => {
  it('answers who sells the meat at the highest price from the invoices', () => {
    render(<DemoChatDock />);
    fireEvent.click(screen.getByRole('button', { name: 'Abrir chat' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Escribir mensaje' }), {
      target: { value: '¿Qué proveedor vende más caro la carne?' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Enviar' }));
    expect(screen.getByText(/12\.180/)).toBeTruthy();
    expect(screen.getByText(/10\.970/)).toBeTruthy();
  });
});
