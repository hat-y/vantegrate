// @vitest-environment jsdom
/** A record on a phone, and the controls the lists share. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
vi.mock('@/core/components/ui/Toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/core/components/entity/EntityFormModal', () => ({ default: () => null }));
vi.mock('@/core/components/entity/PermissionProvider', () => ({ usePermissions: () => ({ canCreate: true }) }));

import StatusPath from '@/core/components/ui/StatusPath';
import StateFilters from '@/core/components/ui/StateFilters';
import RecordHeader from '@/core/components/entity/RecordHeader';
import CreateEntityButton from '@/core/components/entity/CreateEntityButton';

afterEach(cleanup);

describe('the state of a record on a phone', () => {
  const toggle = [{ value: 'activo', label: 'Activo' }, { value: 'inactivo', label: 'Inactivo' }];
  const order = [{ value: 'borrador', label: 'Borrador' }, { value: 'confirmado', label: 'Confirmado' }];

  it('a state that is no process shows as its label, and can still be changed', () => {
    const onSelect = vi.fn();
    render(<StatusPath options={toggle} value="activo" onSelect={onSelect} />);
    const narrow = screen.getByTestId('status-toggle');
    expect(narrow.textContent).toContain('Activo');
    fireEvent.click(within(narrow).getByRole('button', { name: 'Cambiar a Inactivo' }));
    fireEvent.click(screen.getByRole('button', { name: 'Marcar como estado actual' }));
    expect(onSelect).toHaveBeenCalledWith('inactivo');
    // The bar is for wide screens only.
    expect(screen.getByRole('list', { name: 'Pasos' }).className).toContain('hidden');
  });

  it('who cannot change it only reads it, and an order keeps its path', () => {
    render(<StatusPath options={toggle} value="activo" />);
    expect(screen.queryByRole('button')).toBeNull();
    cleanup();
    render(<StatusPath options={order} value="borrador" onSelect={vi.fn()} />);
    expect(screen.queryByTestId('status-toggle')).toBeNull();
    expect(screen.getByRole('list', { name: 'Pasos' }).className).not.toMatch(/(^| )hidden( |$)/);
  });
});

describe('the key values of a record', () => {
  it('gives an e-mail the whole width and leaves empty ones out on a phone', () => {
    render(
      <RecordHeader
        list={{ href: '/x', label: 'Clientes' }} icon="customer" typeLabel="Cliente" name="Ana"
        keys={[
          { id: 'email', label: 'Correo', value: 'administracion.ventas@sudoeste.example.com.ar', wide: true },
          { id: 'family', label: 'Categoría', value: '—', empty: true },
        ]}
      />,
    );
    expect(screen.getByText('Correo').parentElement!.className).toContain('col-span-2');
    expect(screen.getByText('Categoría').parentElement!.className).toContain('hidden');
  });
});

describe('the state buttons of a list', () => {
  const items = [
    { key: 'all', label: 'Todos', count: '5', current: true, href: '/x' },
    { key: 'out', label: 'Sin stock', dot: 'bg-status-danger', count: '2', current: false, href: '/x?state=out' },
  ];
  it('one box per state with its dot, the chosen one in solid navy', () => {
    render(<StateFilters items={items} />);
    const [all, out] = within(screen.getByRole('navigation', { name: 'Estados' })).getAllByRole('link');
    expect(all.className).toContain('bg-primary text-surface');
    expect(all.getAttribute('aria-current')).toBe('true');
    expect(out.querySelector('[aria-hidden="true"]')!.className).toContain('bg-status-danger');
  });
});

describe('«Nuevo»', () => {
  const props = { objectKey: 'Product', slug: 'products', fields: [] };
  it('says it opens a menu with an arrow, and is a plain button without one', () => {
    function renderItems() {
      return <button role="menuitem">Uno</button>;
    }
    render(<CreateEntityButton {...props} menu={() => renderItems} />);
    const button = screen.getByRole('button', { name: '+ Nuevo' });
    expect(button.getAttribute('aria-haspopup')).toBe('menu');
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(button.querySelector('svg')).not.toBeNull();
    fireEvent.click(button);
    expect(button.getAttribute('aria-expanded')).toBe('true');
    cleanup();
    render(<CreateEntityButton {...props} />);
    const plain = screen.getByRole('button', { name: '+ Nuevo' });
    expect(plain.getAttribute('aria-haspopup')).toBeNull();
    expect(plain.querySelector('svg')).toBeNull();
  });
});
