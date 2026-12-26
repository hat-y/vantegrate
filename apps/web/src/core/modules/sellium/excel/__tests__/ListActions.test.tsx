// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
vi.mock('@/core/components/ui/Toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/core/components/entity/EntityFormModal', () => ({
  default: ({ open }: { open: boolean }) => (open ? <div role="dialog" aria-label="Nuevo producto" /> : null),
}));
vi.mock('@/core/components/entity/PermissionProvider', () => ({ usePermissions: () => ({ canCreate: true }) }));
const download = vi.fn();
vi.mock('../download', () => ({ downloadFile: (url: string) => download(url) }));

import ListActions from '../ListActions';

const props = { objectKey: 'Product', slug: 'products', fields: [], canDelete: true };
const exportable = { query: 'q=taladro&sort=-createdAt&columns=Name%2Csku', total: 5007 };

beforeEach(() => download.mockReset().mockResolvedValue(undefined));
afterEach(cleanup);

describe('«Exportar»', () => {
  it('exports what the list shows, in the format chosen, by keyboard', async () => {
    render(<ListActions {...props} exportable={exportable} importHref={null} />);
    const button = screen.getByRole('button', { name: 'Exportar' });
    fireEvent.keyDown(button, { key: 'ArrowDown' });
    const items = screen.getAllByRole('menuitem');
    expect(items.map((i) => i.textContent)).toEqual([expect.stringContaining('Excel (.xlsx)'), expect.stringContaining('CSV')]);
    expect(screen.getByText('Los 5.007 productos, con los filtros y las columnas que ves.')).toBeTruthy();
    expect(document.activeElement).toBe(items[0]);
    fireEvent.click(items[1]);
    expect(download).toHaveBeenCalledWith('/api/objects/Product/records/export?format=csv&q=taladro&sort=-createdAt&columns=Name%2Csku');
  });

  it('is not there without the grant', () => {
    render(<ListActions {...props} exportable={null} importHref={null} />);
    expect(screen.queryByRole('button', { name: 'Exportar' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Más acciones' })).toBeNull();
  });

  it('says it is preparing and, if it fails, that nothing incomplete was left', async () => {
    let fail: (e: unknown) => void = () => {};
    download.mockReturnValueOnce(new Promise((_, reject) => (fail = reject)));
    render(<ListActions {...props} exportable={exportable} importHref={null} />);
    fireEvent.click(screen.getByRole('button', { name: 'Exportar' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Excel/ }));
    expect(screen.getByRole('status').textContent).toContain('Preparando el archivo');
    const { SafeError } = await import('@/core/lib/errors/userError');
    fail(new SafeError('La conexión se cortó antes de terminar. No se descargó ningún archivo.'));
    const dialog = await screen.findByRole('dialog', { name: 'No se pudo generar el Excel' });
    expect(dialog.textContent).toContain('No se descargó ningún archivo.');
    fireEvent.click(screen.getByRole('button', { name: 'Probar de nuevo' }));
    await waitFor(() => expect(download).toHaveBeenCalledTimes(2));
  });
});

describe('«Nuevo»', () => {
  it('stays a plain button without the import grant', () => {
    render(<ListActions {...props} exportable={null} importHref={null} />);
    fireEvent.click(screen.getByTestId('create-entity-button'));
    expect(screen.getByRole('dialog', { name: 'Nuevo producto' })).toBeTruthy();
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('with it, offers one product or many from a file', () => {
    render(<ListActions {...props} exportable={null} importHref="/sellium/products/import" />);
    fireEvent.click(screen.getByTestId('create-entity-button'));
    expect(screen.getByRole('menuitem', { name: /Muchos, desde un Excel o CSV/ }).getAttribute('href')).toBe('/sellium/products/import');
    fireEvent.click(screen.getByRole('menuitem', { name: /Un producto/ }));
    expect(screen.getByRole('dialog', { name: 'Nuevo producto' })).toBeTruthy();
  });

  it('on a phone is plain, and the rest is in «···»', () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('767'), addEventListener() {}, removeEventListener() {} }));
    render(<ListActions {...props} exportable={exportable} importHref="/sellium/products/import" />);
    fireEvent.click(screen.getByTestId('create-entity-button'));
    expect(screen.getByRole('dialog', { name: 'Nuevo producto' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Más acciones' }));
    expect(screen.getAllByRole('menuitem').map((i) => i.textContent?.replace(/(Muchos|5\.007|Para).*/, ''))).toEqual([
      'Traer de Excel o CSV', 'Exportar a Excel', 'Exportar a CSV', 'Papelera de reciclaje',
    ]);
    vi.unstubAllGlobals();
  });
});
