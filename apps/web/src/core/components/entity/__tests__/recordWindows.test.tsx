// @vitest-environment jsdom
// modal-no-description: the window under test sets its own
/** The windows that create and edit a record (sellium-records S25, S25b, S26, S29). */

import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { renderWithQuery } from '@/core/lib/query/testUtils';
import type { FieldDefinition, RecordEnvelope } from '@/core/types/customObjects';

vi.mock('next/navigation', () => ({
  redirect: vi.fn(),
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
}));
vi.mock('@/core/lib/customObjectsClient', () => ({
  createRecord: vi.fn(),
  patchRecord: vi.fn(),
  listFields: vi.fn(),
  getRecord: vi.fn(),
  listRecords: vi.fn(),
}));
const GRANTS = vi.hoisted(() => ({ current: [] as string[] }));
vi.mock('@/core/lib/permissions/requireCapability', () => ({
  requireCapability: vi.fn(async () => ({ profile: 'admin', grants: GRANTS.current })),
}));
const toast = vi.fn();
vi.mock('@/core/components/ui/Toast', () => ({
  ToastProvider: ({ children }: { children: React.ReactNode }) => children,
  useToast: () => ({ toast }),
}));

import EntityFormModal from '../EntityFormModal';
import { PermissionProvider } from '../PermissionProvider';
import { createRecord, patchRecord } from '@/core/lib/customObjectsClient';

let n = 0;
function field(apiName: string, label: string, over: Partial<FieldDefinition> = {}): FieldDefinition {
  n += 1;
  return {
    id: `f-${apiName}`,
    objectId: 'o',
    apiName,
    label,
    kind: 'text',
    required: false,
    isUnique: false,
    defaultValue: null,
    config: {},
    isIndexed: false,
    isActive: true,
    displayOrder: n,
    version: 1,
    createdAt: '',
    updatedAt: '',
    ...over,
  };
}

const section = (key: string, label: string, order: number) => ({ key, label, order });
const TAX = section('datos_fiscales', 'Datos fiscales', 20);
const ADDRESS = section('direccion', 'Dirección', 30);
const CUSTOMER = [
  field('Name', 'Nombre', { required: true, askOnCreate: true }),
  field('email', 'Correo', { askOnCreate: true, formOrder: 2 }),
  field('phone', 'Teléfono', { askOnCreate: true, formOrder: 1 }),
  field('status', 'Estado', {
    kind: 'picklist',
    askOnCreate: false,
    defaultValue: 'activo',
    config: { options: ['activo', 'inactivo'] },
  }),
  field('notas', 'Notas', { formSpan: 12 }),
  field('identificacion', 'Identificación', { section: TAX }),
  field('customerType', 'Tipo', {
    kind: 'picklist',
    section: TAX,
    askOnCreate: true,
    formOrder: -1,
    config: { options: ['Persona', 'Empresa'] },
  }),
  field('direccion', 'Calle y número', { section: ADDRESS }),
  field('slug', 'Slug', { askOnCreate: false, systemFilled: 'whenEmpty' }),
];

function grantsFor(resource: string, fields: FieldDefinition[]) {
  return [
    ...['read', 'create', 'edit'].map((a) => `${resource}:${a}`),
    ...fields.map((f) => `${resource}.${f.apiName}:edit`),
  ];
}

interface Open {
  fields?: FieldDefinition[];
  mode?: 'create' | 'edit';
  record?: RecordEnvelope | null;
  grants?: string[];
  objectKey?: string;
  label?: string;
}
const onClose = vi.fn();
function open({ fields = CUSTOMER, mode = 'create', record = null, grants, objectKey = 'Customer', label = 'Cliente' }: Open = {}) {
  GRANTS.current = grants ?? grantsFor('customers', fields);
  return renderWithQuery(
    <PermissionProvider
      value={{ apiName: objectKey, canRead: true, canCreate: true, canEdit: true, canDelete: false, profile: 'admin', grants: GRANTS.current }}
    >
      <EntityFormModal
        open
        onClose={onClose}
        mode={mode}
        objectKey={objectKey}
        slug="customers"
        recordId={record?.id}
        fields={fields}
        record={record}
        objectLabels={{ label }}
      />
    </PermissionProvider>,
  );
}

const record = (data: Record<string, unknown>): RecordEnvelope => ({
  id: 'r1',
  objectId: 'o',
  data,
  createdAt: '',
  updatedAt: '',
  deletedAt: null,
  createdBy: '',
  lastModifiedBy: '',
});

const input = (name: RegExp | string) => screen.getByLabelText(name) as HTMLInputElement;
const form = () => document.querySelector('form') as HTMLFormElement;
const more = () => document.querySelector('details') as HTMLDetailsElement;
const primary = () => screen.getByTestId('entity-form-submit') as HTMLButtonElement;
const type = (name: RegExp | string, value: string) => fireEvent.change(input(name), { target: { value } });
/** The labels of the window in order, above «Más datos». */
const upFront = () =>
  [...form().querySelectorAll('[data-form-field]')]
    .filter((el) => !el.closest('details'))
    .map((el) => el.getAttribute('data-form-field'));

const platform = (value: string) =>
  Object.defineProperty(window.navigator, 'platform', { value, configurable: true });
const touch = (matches: boolean) => {
  window.matchMedia = ((query: string) => ({
    matches,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
};

beforeEach(() => {
  vi.mocked(createRecord).mockReset().mockResolvedValue(record({}) as never);
  vi.mocked(patchRecord).mockReset().mockResolvedValue(record({}) as never);
  onClose.mockReset();
  touch(false);
  platform('Win32');
});
afterEach(cleanup);

describe('what a create window asks', () => {
  it('shows what is asked, in its order, and the rest under «Más datos», closed', () => {
    open();
    expect(screen.getByRole('dialog', { name: 'Nuevo cliente' })).toBeTruthy();
    expect(upFront()).toEqual(['customerType', 'Name', 'phone', 'email']);
    expect(more().open).toBe(false);
    expect(more().querySelector('summary')?.textContent).toContain('Más datos');
    expect(more().querySelector('summary')?.textContent).toContain('Datos fiscales, dirección y notas');
    expect([...more().querySelectorAll('[data-form-field]')].map((el) => el.getAttribute('data-form-field'))).toEqual([
      'identificacion',
      'direccion',
      'notas',
    ]);
    // The system's and what nobody asks when creating are nowhere.
    expect(screen.queryByText('Slug')).toBeNull();
    expect(screen.queryByText('Estado')).toBeNull();
    expect(primary().textContent).toBe('Crear cliente');
  });

  it('offers two options of an asked field side by side, the first one chosen', () => {
    open();
    const group = screen.getByRole('radiogroup', { name: 'Tipo' });
    const options = within(group).getAllByRole('radio') as HTMLInputElement[];
    expect(options.map((o) => [o.value, o.checked])).toEqual([
      ['Persona', true],
      ['Empresa', false],
    ]);
  });

  it('never mentions what may not be read nor asks what may not be written', () => {
    const grants = grantsFor('customers', CUSTOMER).filter((g) => !/identificacion|direccion|phone/.test(g));
    grants.push('customers.phone:read');
    open({ grants });
    expect(upFront()).toEqual(['customerType', 'Name', 'email']);
    expect(document.body.textContent).not.toContain('Identificación');
    expect(more().querySelector('summary')?.textContent).not.toContain('irección');
  });

  it('asks the required fields of an object without asked ones, and all of them when few', () => {
    const own = [
      field('Name__c', 'Nombre', { required: true }),
      field('zone', 'Zona'),
      field('note', 'Nota'),
    ];
    open({ fields: own, grants: grantsFor('testobj', own), objectKey: 'testobj__c', label: 'Zona' });
    expect(screen.getByRole('dialog', { name: 'Crear zona' })).toBeTruthy();
    expect(upFront()).toEqual(['Name__c', 'zone', 'note']);
    expect(more()).toBeNull();
  });

  it('starts with the name, whatever place the stored order gives it', () => {
    const own = [field('zone', 'Zona', { displayOrder: 0 }), field('Name__c', 'Nombre', { required: true, displayOrder: 0 })];
    open({ fields: own, grants: grantsFor('testobj', own), objectKey: 'testobj__c', label: 'Equipo' });
    expect(upFront()).toEqual(['Name__c', 'zone']);
  });

  it('writes a long text on two lines, where Enter stays', () => {
    const own = [field('Name__c', 'Nombre', { required: true }), field('memo', 'Memo', { config: { maxLength: 1000 } })];
    open({ fields: own, grants: grantsFor('testobj', own), objectKey: 'testobj__c', label: 'Equipo' });
    const memo = screen.getByLabelText('Memo');
    expect(memo.tagName).toBe('TEXTAREA');
    memo.focus();
    expect(fireEvent.keyDown(memo, { key: 'Enter' })).toBe(true);
    expect(document.activeElement).toBe(memo);
  });

  it('keeps only the required ones up front when there are many', () => {
    const own = [
      field('Name__c', 'Nombre', { required: true }),
      ...'abcdefg'.split('').map((c) => field(c, c.toUpperCase())),
      field('code', 'Código', { required: true }),
    ];
    open({ fields: own, grants: grantsFor('testobj', own), objectKey: 'testobj__c', label: 'Equipo' });
    expect(upFront()).toEqual(['Name__c', 'code']);
    expect(more().open).toBe(false);
  });

  it('starts a required number without a default empty, and asks for it', async () => {
    const own = [field('Name__c', 'Nombre', { required: true }), field('size', 'Tamaño', { kind: 'number', required: true })];
    open({ fields: own, grants: grantsFor('testobj', own), objectKey: 'testobj__c', label: 'Equipo' });
    expect(input(/Tamaño/).value).toBe('');
    // The window has put the cursor in its first field.
    await act(async () => {});
    type(/Nombre/, 'Uno');
    await act(async () => fireEvent.click(primary()));
    expect(createRecord).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(input(/Tamaño/));
    expect(input(/Tamaño/).getAttribute('aria-invalid')).toBe('true');
  });
});

describe('editing', () => {
  it('shows its sections at once, without what the system writes', () => {
    open({ mode: 'edit', record: record({ Name: 'Ana', status: 'activo' }) });
    expect(screen.getByRole('dialog', { name: 'Editar cliente' })).toBeTruthy();
    expect(more()).toBeNull();
    expect(screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual([
      'Datos fiscales',
      'Dirección',
    ]);
    expect(screen.queryByText('Slug')).toBeNull();
    const status = input('Estado') as unknown as HTMLSelectElement;
    expect([...status.options].map((o) => o.textContent)).toEqual(['Elegir', 'Activo', 'Inactivo']);
    expect(primary().textContent).toBe('Guardar cambios');
  });
});

describe('the stock of a product being edited', () => {
  const fields = [
    field('Name', 'Nombre', { required: true, askOnCreate: true }),
    field('stock', 'Stock', { kind: 'number', askOnCreate: true, systemFilled: 'afterCreate' }),
  ];
  const edit = (more: string[]) =>
    open({
      fields,
      mode: 'edit',
      record: record({ Name: 'Taladro', stock: 12 }),
      objectKey: 'Product',
      label: 'Producto',
      grants: [...grantsFor('products', fields), ...more],
    });

  it('is read, with «Ajustar stock» for who may adjust it', () => {
    edit(['tool.sellium-stock-adjust:execute']);
    expect(screen.getByRole('button', { name: 'Ajustar stock' })).toBeTruthy();
    expect(screen.queryByRole('spinbutton', { name: /Stock/ })).toBeNull();
    expect(document.querySelector('[data-form-field="stock"]')?.textContent).toContain('12');
  });

  it('offers nothing to who may not', () => {
    edit([]);
    expect(screen.queryByRole('button', { name: 'Ajustar stock' })).toBeNull();
  });
});

describe('keys', () => {
  it('puts the cursor in the first field to type', async () => {
    open();
    await waitFor(() => expect(document.activeElement).toBe(input(/Nombre/)));
  });

  it('goes to the next field with Enter', () => {
    open();
    input(/Nombre/).focus();
    fireEvent.keyDown(input(/Nombre/), { key: 'Enter' });
    expect(document.activeElement).toBe(input('Teléfono'));
    fireEvent.keyDown(input('Teléfono'), { key: 'Enter' });
    expect(document.activeElement).toBe(input('Correo'));
    expect(createRecord).not.toHaveBeenCalled();
  });

  it.each([
    ['Ctrl', { ctrlKey: true }],
    ['⌘', { metaKey: true }],
  ])('saves with %s+Enter', async (_, modifier) => {
    open();
    type(/Nombre/, 'Ana');
    await act(async () => fireEvent.keyDown(input(/Nombre/), { key: 'Enter', ...modifier }));
    await waitFor(() => expect(createRecord).toHaveBeenCalledTimes(1)).catch((e) => {
      console.log(document.body.textContent);
      throw e;
    });
  });

  it.each([
    ['MacIntel', '⌘ Enter guarda'],
    ['Win32', 'Ctrl+Enter guarda'],
    ['Linux x86_64', 'Ctrl+Enter guarda'],
  ])('says the keys of %s at the foot', (name, hint) => {
    platform(name);
    open();
    expect(screen.getByTestId('form-shortcut').textContent).toBe(hint);
  });

  it('says no keys on a phone', () => {
    touch(true);
    open();
    expect(screen.queryByTestId('form-shortcut')).toBeNull();
    expect(document.body.textContent).not.toMatch(/Enter|Ctrl|⌘/);
  });
});

describe('closing', () => {
  const closers: Array<[string, () => void]> = [
    ['X', () => fireEvent.click(screen.getByTestId('modal-shell-close'))],
    ['Cancelar', () => fireEvent.click(screen.getByTestId('entity-form-cancel'))],
    ['Escape', () => fireEvent.keyDown(document, { key: 'Escape' })],
    ['outside', () => fireEvent.click(screen.getByTestId('modal-shell-root'))],
  ];

  it.each(closers)('closes at once by %s without changes', (_, close) => {
    open();
    close();
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('¿Salir sin guardar?')).toBeNull();
  });

  it.each(closers)('asks before closing by %s with something typed', async (_, close) => {
    open();
    type(/Nombre/, 'Ana');
    await act(async () => close());
    expect(screen.getByRole('dialog', { name: '¿Salir sin guardar?' })).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Seguir editando' })));
    expect(onClose).not.toHaveBeenCalled();
    expect(input(/Nombre/).value).toBe('Ana');
    await act(async () => close());
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Salir sin guardar' })));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('closes only the question with Escape while it is open', async () => {
    open();
    type(/Nombre/, 'Ana');
    await act(async () => fireEvent.keyDown(document, { key: 'Escape' }));
    await act(async () => fireEvent.keyDown(document, { key: 'Escape' }));
    expect(screen.queryByText('¿Salir sin guardar?')).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe('saving', () => {
  it('takes the person to the empty required field and announces it', async () => {
    open();
    await act(async () => fireEvent.click(primary()));
    expect(createRecord).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(input(/Nombre/));
    expect(screen.getByRole('alert').textContent).toBe('Completá «Nombre».');
  });

  it('opens «Más datos» for a refusal of a hidden field and loses nothing', async () => {
    const { CustomObjectError } = await import('@/core/types/customObjects');
    vi.mocked(createRecord).mockRejectedValue(
      new CustomObjectError(400, 'VALIDATION_ERROR', 'no', [{ path: 'identificacion', message: 'identificacion: too long' }]),
    );
    open();
    type(/Nombre/, 'Ana');
    type('Identificación', '123');
    await act(async () => fireEvent.click(primary()));
    await waitFor(() => expect(more().open).toBe(true));
    expect(document.activeElement).toBe(input('Identificación'));
    expect(input('Identificación').value).toBe('123');
    expect(input(/Nombre/).value).toBe('Ana');
    expect(screen.getAllByRole('alert').length).toBeGreaterThan(0);
  });

  it('says a refusal of one field once, on that field', async () => {
    const { CustomObjectError } = await import('@/core/types/customObjects');
    vi.mocked(createRecord).mockRejectedValue(
      new CustomObjectError(400, 'INVALID_EMAIL', 'Escribí un correo válido.', [{ path: '/data/email', message: 'x' }]),
    );
    open();
    type(/Nombre/, 'Ana');
    type('Correo', 'mal');
    await act(async () => fireEvent.click(primary()));
    await waitFor(() => expect(document.activeElement).toBe(input('Correo')));
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(input('Correo').value).toBe('mal');
  });

  it('does not create two on a double click', async () => {
    let release: (value: unknown) => void = () => {};
    vi.mocked(createRecord).mockReturnValue(new Promise((resolve) => (release = resolve)) as never);
    open();
    type(/Nombre/, 'Ana');
    await act(async () => {
      fireEvent.submit(form());
      fireEvent.submit(form());
    });
    await act(async () => release(record({})));
    expect(createRecord).toHaveBeenCalledTimes(1);
  });
});
