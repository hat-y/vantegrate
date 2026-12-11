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
  it('opens a mock thread that already has the invoice', () => {
    render(<DemoChatDock />);
    fireEvent.click(screen.getByRole('button', { name: 'Abrir chat' }));
    fireEvent.click(screen.getByRole('button', { name: /Mariana López/ }));
    expect(screen.getByText(/factura del asado/)).toBeTruthy();
    expect(screen.getByText(/ARC-000228/)).toBeTruthy();

    fireEvent.change(screen.getByRole('textbox', { name: 'Escribir mensaje' }), {
      target: { value: '¿Quién está más caro en el asado?' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Enviar' }));
    expect(screen.getByText('¿Quién está más caro en el asado?')).toBeTruthy();
    expect(screen.getByText(/12\.180/)).toBeTruthy();
  });
});
