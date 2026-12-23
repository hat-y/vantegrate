// @vitest-environment jsdom
//
// The VantiOS panel is fetched on first use; its button is there from the start. The chunk loader is
// the network seam here (a failed chunk is a failed request); the API is faked at fetch.
import React from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { VantiosChatLoader, type LoadVantios } from '@/core/components/vantios/VantiosChatLoader';
import { resetNavigationStore } from '@/core/navigation/navigationStore';

vi.mock('next/navigation', () => ({ usePathname: () => '/inicio', useRouter: () => ({ push: vi.fn() }) }));

const real: LoadVantios = () => import('@/core/modules/vantios/VantiosChat');

// Compiled once ahead: on a busy machine the first import takes longer than a `waitFor` allows.
beforeAll(async () => {
  await real();
}, 60_000);

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 404 })));
  window.history.replaceState(null, '', '/inicio');
  window.sessionStorage.clear();
});
afterEach(() => {
  cleanup();
  resetNavigationStore();
  vi.unstubAllGlobals();
});

function Shell({ load }: { load: LoadVantios }) {
  const [open, setOpen] = React.useState(false);
  return <VantiosChatLoader username="Ana" open={open} onOpenChange={setOpen} load={load} />;
}
const button = () => screen.getByRole('button', { name: 'Abrir VantiOS' });
const panel = () => screen.queryByRole('complementary', { name: 'VantiOS' });
const composer = () => screen.getByRole('textbox') as HTMLTextAreaElement;

describe('VantiosChatLoader', () => {
  it('muestra el botón enseguida y no pide el panel hasta usarlo', () => {
    const load = vi.fn(real);
    render(<Shell load={load} />);
    expect(button().getAttribute('aria-expanded')).toBe('false');
    expect(load).not.toHaveBeenCalled();
    expect(panel()).toBeNull();
  });

  it('el botón lleva la marca fija, no la animada', () => {
    render(<Shell load={real} />);
    expect(button().querySelector('svg.vantios-logo')?.getAttribute('aria-hidden')).toBe('true');
    expect(button().querySelector('.vantios-mark')).toBeNull();
  });

  it('lo trae al pasar por encima, sin montarlo', () => {
    const load = vi.fn(real);
    render(<Shell load={load} />);
    fireEvent.mouseEnter(button());
    expect(load).toHaveBeenCalled();
    expect(panel()).toBeNull();
  });

  it('al abrirlo entra el foco en el mensaje, y al cerrar vuelve al botón sin perder el borrador', async () => {
    render(<Shell load={real} />);
    button().focus();
    fireEvent.click(button());
    await waitFor(() => expect(document.activeElement).toBe(composer()));
    fireEvent.change(composer(), { target: { value: 'un borrador' } });
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar VantiOS (Esc)' }));
    expect(document.activeElement).toBe(button());
    fireEvent.click(button());
    expect(composer().value).toBe('un borrador');
  });

  it('se abre con Ctrl+J antes de estar cargado', async () => {
    render(<Shell load={real} />);
    fireEvent.keyDown(window, { key: 'j', ctrlKey: true });
    await waitFor(() => expect(panel()?.getAttribute('data-open')).toBe('true'));
  });

  it('un enlace a los guardados lo abre', async () => {
    window.history.replaceState(null, '', '/inicio?vantiosView=saved');
    render(<Shell load={real} />);
    await waitFor(() => expect(panel()?.getAttribute('data-open')).toBe('true'));
  });

  it('si no carga lo dice y deja reintentar', async () => {
    const load = vi.fn<LoadVantios>().mockRejectedValueOnce(new Error('chunk')).mockImplementation(real);
    render(<Shell load={load} />);
    await act(async () => fireEvent.click(button()));
    expect(screen.getByRole('alert').textContent).toContain('No se pudo abrir VantiOS.');
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    await waitFor(() => expect(panel()?.getAttribute('data-open')).toBe('true'));
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
