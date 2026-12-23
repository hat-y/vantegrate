// @vitest-environment jsdom
// sellium-records S14: the pictures of a product, from its record, its forms and its header.
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { renderWithQuery } from '@/core/lib/query/testUtils';
import EntityDetailView from '@/core/components/entity/EntityDetailView';
import EntityFormModal from '@/core/components/entity/EntityFormModal';
import { PermissionProvider } from '@/core/components/entity/PermissionProvider';
import { ToastProvider } from '@/core/components/ui/Toast';
import type { FieldDefinition, RecordEnvelope } from '@/core/types/customObjects';

const router = { refresh: vi.fn(), push: vi.fn(), replace: vi.fn() };
vi.mock('next/navigation', () => ({ useRouter: () => router }));
vi.mock('@/core/modules/stock/actions', () => ({
  adjustStockAction: vi.fn(),
  stockMovementsAction: vi.fn(async () => ({ kind: 'ok', items: [], nextCursor: null })),
}));
const createRecord = vi.fn();
vi.mock('@/core/lib/customObjectsClient', () => ({
  createRecord: (...a: unknown[]) => createRecord(...a),
  patchRecord: vi.fn(),
}));
const GRANTS = ['products:create', 'products:edit', 'products.Name:edit', 'products.imageKeys:edit'];
vi.mock('@/core/lib/permissions/requireCapability', () => ({
  requireCapability: async () => ({ grants: GRANTS }),
}));

const field = (apiName: string, label: string, displayOrder: number) =>
  ({
    id: apiName,
    objectId: 'o',
    apiName,
    label,
    kind: 'text',
    required: false,
    isUnique: false,
    defaultValue: null,
    config: null,
    isIndexed: false,
    isActive: true,
    displayOrder,
    version: 1,
    createdAt: '',
    updatedAt: '',
  }) as FieldDefinition;
const FIELDS = [field('Name', 'Nombre', 0), { ...field('imageKeys', 'Imágenes', 1), systemFilled: 'files' as const }];

const record = (pictures?: string[]): RecordEnvelope => ({
  id: 'p1',
  objectId: 'o',
  data: { Name: 'Taladro', imageKeys: 'clave-vieja' },
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  deletedAt: null,
  createdBy: 'u',
  lastModifiedBy: 'u',
  ...(pictures ? { pictures } : {}),
});

function wrap(ui: React.ReactElement, grants: string[] = GRANTS, canEdit = true) {
  return renderWithQuery(
    <PermissionProvider
      value={{
        apiName: 'Product',
        canRead: true,
        canCreate: canEdit,
        canEdit,
        canDelete: false,
        profile: 'user',
        grants: ['products:read', 'products.Name:read', 'products.imageKeys:read', ...grants],
      }}
    >
      <ToastProvider>{ui}</ToastProvider>
    </PermissionProvider>,
  );
}

const page = (pictures?: string[], grants?: string[], canEdit?: boolean) =>
  wrap(
    <EntityDetailView objectKey="Product" slug="products" recordId="p1" record={record(pictures)} fields={FIELDS} />,
    grants,
    canEdit,
  );

/** The server: the ids of the product's pictures, main first. */
let stored: string[] = [];
let calls: string[] = [];
const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input);
  const method = init?.method ?? 'GET';
  calls.push(`${method} ${url}`);
  if (method === 'GET' && url === '/api/products/p1/pictures') {
    return Response.json(stored.map((id, position) => ({ id, position })));
  }
  const main = /^\/api\/pictures\/(\w+)\/main$/.exec(url);
  if (method === 'POST' && main) {
    stored = [main[1], ...stored.filter((id) => id !== main[1])];
    return new Response(null, { status: 204 });
  }
  const one = /^\/api\/pictures\/(\w+)$/.exec(url);
  if (method === 'DELETE' && one) {
    stored = stored.filter((id) => id !== one[1]);
    return new Response(null, { status: 204 });
  }
  throw new Error(`Unexpected request: ${method} ${url}`);
});

class FakeXhr {
  static all: FakeXhr[] = [];
  upload: { onprogress: ((e: unknown) => void) | null } = { onprogress: null };
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  status = 0;
  responseText = '';
  url = '';
  name = '';
  open(_method: string, url: string) {
    this.url = url;
  }
  send(form: FormData) {
    this.name = (form.get('file') as File).name;
    FakeXhr.all.push(this);
  }
  async progress(percent: number) {
    await act(async () => this.upload.onprogress?.({ lengthComputable: true, loaded: percent, total: 100 }));
  }
  async answer(status: number, body: unknown = {}) {
    this.status = status;
    this.responseText = JSON.stringify(body);
    await act(async () => this.onload?.());
  }
}

function file(name: string, type = 'image/png', size = 1000): File {
  const made = new File(['x'], name, { type });
  Object.defineProperty(made, 'size', { value: size });
  return made;
}

async function choose(files: File[]) {
  await act(async () => {
    fireEvent.change(screen.getByLabelText('Elegir fotos'), { target: { files } });
  });
}

/** Whether leaving the page now would ask. */
function leaveWarns() {
  const event = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}

const section = () => screen.getByRole('region', { name: 'Fotos' });
const shown = () =>
  within(section())
    .queryAllByRole('img')
    .map((img) => img.getAttribute('src'));

beforeEach(() => {
  stored = [];
  calls = [];
  FakeXhr.all = [];
  vi.clearAllMocks();
  vi.stubGlobal('fetch', fetchMock);
  vi.stubGlobal('XMLHttpRequest', FakeXhr);
  // jsdom has no layout; a refused form scrolls to its first field.
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('the pictures of a product in its record', () => {
  it('shows them without asking for anything, the main one also in the header', () => {
    page(['a', 'b']);
    expect(shown()).toEqual(['/api/pictures/a', '/api/pictures/b']);
    const first = within(section()).getByRole('img', { name: 'Foto principal de Taladro' });
    for (const attribute of ['width', 'height']) expect(first.getAttribute(attribute)).toBeTruthy();
    expect(first.getAttribute('loading')).toBe('lazy');
    within(section()).getByRole('img', { name: 'Foto 2 de Taladro' });
    const header = screen.getByTestId('entity-detail-header');
    expect(within(header).getByRole('img', { name: 'Foto principal de Taladro' }).getAttribute('src')).toBe(
      '/api/pictures/a',
    );
    expect(within(header).queryByTestId('record-icon')).toBeNull();
    // The keys typed before are not a field anywhere.
    expect(screen.queryByText('Imágenes')).toBeNull();
    expect(screen.queryByText('clave-vieja')).toBeNull();
    expect(calls).toEqual([]);
  });

  it('keeps the icon and offers to add the first one', () => {
    page([]);
    expect(within(screen.getByTestId('entity-detail-header')).getByTestId('record-icon')).toBeTruthy();
    expect(section().textContent).toContain('Todavía no tiene fotos.');
    within(section()).getByRole('button', { name: 'Agregar fotos' });
  });

  it('has no section for who gets no pictures (no licence or no field)', () => {
    page(undefined);
    expect(screen.queryByRole('region', { name: 'Fotos' })).toBeNull();
    expect(within(screen.getByTestId('entity-detail-header')).getByTestId('record-icon')).toBeTruthy();
  });

  it.each([
    ['only reads', ['products:read'], false],
    ['edits the product but not the field', ['products:edit'], true],
  ])('shows them without buttons to who %s', (_who, grants, canEdit) => {
    page(['a', 'b'], grants, canEdit);
    expect(shown()).toHaveLength(2);
    expect(within(section()).queryByRole('button')).toBeNull();
    expect(screen.queryByLabelText('Elegir fotos')).toBeNull();
    expect(screen.queryByLabelText('Sacar una foto')).toBeNull();
  });

  it('opens the camera of a phone from its own button', () => {
    page([]);
    const camera = screen.getByLabelText('Sacar una foto');
    expect(camera.getAttribute('capture')).toBe('environment');
    expect(within(section()).getByRole('button', { name: 'Sacar foto' }).className).toContain('sm:hidden');
  });

  it('refuses a wrong type, a too big and an empty file without sending them', async () => {
    page([]);
    await choose([file('lista.pdf', 'application/pdf'), file('enorme.png', 'image/png', 5 * 1024 * 1024 + 1), file('vacia.png', 'image/png', 0)]);
    const text = section().textContent;
    expect(text).toContain('lista.pdf');
    expect(text).toContain('No es una foto. Usá JPG, PNG, WebP, GIF o AVIF.');
    expect(text).toContain('Supera los 5 MB. Elegí una más chica.');
    expect(text).toContain('El archivo está vacío.');
    expect(FakeXhr.all).toEqual([]);
    expect(within(section()).queryByRole('button', { name: /Reintentar/ })).toBeNull();
    fireEvent.click(within(section()).getByRole('button', { name: 'Descartar lista.pdf' }));
    expect(section().textContent).not.toContain('lista.pdf');
    expect(leaveWarns()).toBe(false);
  });

  it('uploads several one after another with their progress; a failed one can be tried again', async () => {
    page([]);
    await choose([file('frente.png'), file('mal.png'), file('atras.png', 'image/png', 5 * 1024 * 1024)]);
    expect(FakeXhr.all.map((x) => [x.url, x.name])).toEqual([['/api/products/p1/pictures', 'frente.png']]);
    expect(leaveWarns()).toBe(true);
    await FakeXhr.all[0].progress(40);
    expect(
      within(section()).getByRole('progressbar', { name: 'Subiendo frente.png' }).getAttribute('aria-valuenow'),
    ).toBe('40');

    stored = ['a'];
    await FakeXhr.all[0].answer(201, { id: 'a' });
    await waitFor(() => expect(FakeXhr.all).toHaveLength(2));
    expect(shown()).toEqual(['/api/pictures/a']);
    // A renamed file that is not an image: the server says so.
    await FakeXhr.all[1].answer(415, { code: 'STORAGE_CONTENT_TYPE_NOT_ALLOWED' });
    await waitFor(() => expect(FakeXhr.all).toHaveLength(3));
    stored = ['a', 'c'];
    await FakeXhr.all[2].answer(201, { id: 'c' });
    expect(shown()).toEqual(['/api/pictures/a', '/api/pictures/c']);
    expect(section().textContent).toContain('El archivo no es una imagen válida.');
    expect(leaveWarns()).toBe(false);
    expect(router.refresh).toHaveBeenCalled();

    fireEvent.click(within(section()).getByRole('button', { name: 'Reintentar mal.png' }));
    await waitFor(() => expect(FakeXhr.all).toHaveLength(4));
    expect(leaveWarns()).toBe(true);
    stored = ['a', 'c', 'b'];
    await FakeXhr.all[3].answer(201, { id: 'b' });
    expect(shown()).toHaveLength(3);
    expect(section().textContent).not.toContain('mal.png');
  });

  it.each([
    [503, 'No se pueden subir fotos en este momento. Avisale a un administrador.'],
    [403, 'No tenés permiso para cambiar las fotos.'],
    [500, 'No se pudo subir. Intentá de nuevo.'],
  ])('says why in words when the server answers %i, and the record stays', async (status, message) => {
    page(['a']);
    await choose([file('frente.png')]);
    await FakeXhr.all[0].answer(status, { error: 'STORAGE_NOT_CONFIGURED at /srv' });
    expect(section().textContent).toContain(message);
    expect(section().textContent).not.toContain('STORAGE');
    expect(shown()).toEqual(['/api/pictures/a']);
  });

  it('takes the files dropped on it', async () => {
    page([]);
    await act(async () => {
      fireEvent.drop(section(), { dataTransfer: { files: [file('soltada.png')] } });
    });
    expect(FakeXhr.all.map((x) => x.name)).toEqual(['soltada.png']);
  });

  it('chooses the main one', async () => {
    stored = ['a', 'b'];
    page(['a', 'b']);
    expect(within(section()).queryByRole('button', { name: 'Hacer principal la foto 1' })).toBeNull();
    fireEvent.click(within(section()).getByRole('button', { name: 'Hacer principal la foto 2' }));
    await waitFor(() => expect(shown()).toEqual(['/api/pictures/b', '/api/pictures/a']));
    expect(calls).toEqual(['POST /api/pictures/b/main', 'GET /api/products/p1/pictures']);
    expect(router.refresh).toHaveBeenCalled();
  });

  it('removes one after a question, the main one and the last one too', async () => {
    stored = ['a', 'b'];
    page(['a', 'b']);
    fireEvent.click(within(section()).getByRole('button', { name: 'Quitar la foto 1' }));
    const question = await screen.findByRole('dialog', { name: 'Quitar foto' });
    expect(question.getAttribute('aria-describedby')).toBeTruthy();
    fireEvent.click(within(question).getByRole('button', { name: 'Volver' }));
    expect(calls).toEqual([]);

    fireEvent.click(within(section()).getByRole('button', { name: 'Quitar la foto 1' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Quitar' }));
    await waitFor(() => expect(shown()).toEqual(['/api/pictures/b']));
    within(section()).getByRole('img', { name: 'Foto principal de Taladro' });

    fireEvent.click(within(section()).getByRole('button', { name: 'Quitar la foto 1' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Quitar' }));
    await waitFor(() => expect(shown()).toEqual([]));
    expect(section().textContent).toContain('Todavía no tiene fotos.');
  });

  it('says when a change could not be made', async () => {
    page(['a', 'b']);
    fetchMock.mockResolvedValueOnce(Response.json({}, { status: 500 }));
    fireEvent.click(within(section()).getByRole('button', { name: 'Hacer principal la foto 2' }));
    expect((await within(section()).findByRole('alert')).textContent).toBe(
      'No se pudo cambiar la foto principal. Intentá de nuevo.',
    );
    fetchMock.mockResolvedValueOnce(Response.json({}, { status: 500 }));
    fireEvent.click(within(section()).getByRole('button', { name: 'Quitar la foto 2' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Quitar' }));
    await waitFor(() =>
      expect(within(section()).getByRole('alert').textContent).toBe('No se pudo quitar la foto. Intentá de nuevo.'),
    );
    expect(shown()).toEqual(['/api/pictures/a', '/api/pictures/b']);
  });

  it('keeps the place of a picture that cannot be loaded', () => {
    page(['a']);
    fireEvent.error(within(section()).getByRole('img'));
    expect(section().textContent).toContain('No se pudo cargar');
  });
});

describe('the pictures in the forms of a product', () => {
  function form(mode: 'create' | 'edit', onClose = vi.fn(), grants = GRANTS) {
    wrap(
      <EntityFormModal
        description="Producto."
        open
        onClose={onClose}
        mode={mode}
        objectKey="Product"
        slug="products"
        recordId={mode === 'edit' ? 'p1' : undefined}
        fields={FIELDS}
        record={mode === 'edit' ? record(['a']) : null}
      />,
      grants,
    );
    return onClose;
  }

  it('the edit form changes them and asks for no key or address', async () => {
    form('edit');
    expect(shown()).toEqual(['/api/pictures/a']);
    expect(screen.queryByText('Imágenes')).toBeNull();
    expect(document.querySelector('[name="imageKeys"]')).toBeNull();
    await choose([file('otra.png')]);
    expect(FakeXhr.all[0].url).toBe('/api/products/p1/pictures');
    for (const button of within(section()).getAllByRole('button')) {
      expect(button.getAttribute('type')).toBe('button');
    }
  });

  it('a new product takes its pictures right after it is created', async () => {
    createRecord.mockResolvedValue({ id: 'p1' });
    const onClose = form('create');
    expect(screen.queryByRole('region', { name: 'Fotos' })).toBeNull();
    fireEvent.submit(document.querySelector('form') as HTMLFormElement);
    await screen.findByRole('region', { name: 'Fotos' });
    expect(onClose).not.toHaveBeenCalled();
    await choose([file('frente.png')]);
    stored = ['a'];
    await FakeXhr.all[0].answer(201, { id: 'a' });
    expect(shown()).toEqual(['/api/pictures/a']);
    fireEvent.click(screen.getByRole('button', { name: 'Listo' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('a create that fails keeps what was typed and opens no pictures', async () => {
    createRecord.mockRejectedValue(new Error('boom'));
    const onClose = form('create', vi.fn(), GRANTS);
    fireEvent.change(screen.getByRole('textbox', { name: /Nombre/ }), { target: { value: 'Taladro nuevo' } });
    fireEvent.submit(document.querySelector('form') as HTMLFormElement);
    await screen.findAllByText('Error desconocido al guardar.');
    expect(screen.getByRole('textbox', { name: /Nombre/ })).toHaveProperty('value', 'Taladro nuevo');
    expect(screen.queryByRole('region', { name: 'Fotos' })).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('who may not change pictures just closes after creating', async () => {
    createRecord.mockResolvedValue({ id: 'p1' });
    const onClose = form('create', vi.fn(), ['products:edit', 'products.Name:edit']);
    fireEvent.submit(document.querySelector('form') as HTMLFormElement);
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(screen.queryByRole('region', { name: 'Fotos' })).toBeNull();
    expect(calls).toEqual([]);
  });

  it('a tenant without the media licence just closes after creating', async () => {
    createRecord.mockResolvedValue({ id: 'p1' });
    fetchMock.mockResolvedValueOnce(Response.json({ code: 'MODULE_NOT_LICENSED' }, { status: 403 }));
    const onClose = form('create');
    fireEvent.submit(document.querySelector('form') as HTMLFormElement);
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });
});
