// @vitest-environment jsdom
// S13 · S19f: the window of the photo. Only HTTP is faked; decoding and drawing an image do not exist
// in jsdom, so those browser calls are stood in for and what is drawn is read back.
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ToastProvider } from '@/core/components/ui/Toast';
import { QueryTestWrapper } from '@/core/lib/query/testUtils';

const refresh = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));

import { PhotoWindow, type PhotoWindowProps } from '../PhotoWindow';

const fetchMock = vi.fn();
const draw = vi.fn();
const decode = vi.fn();
const sizes: Array<[number, number, string]> = [];

const reply = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

beforeEach(() => {
  sizes.length = 0;
  fetchMock.mockReset().mockImplementation(async () => reply(200, { photoUrl: '/api/v1/users/u1/photo?v=2' }));
  decode.mockReset().mockImplementation(async () => ({ width: 1600, height: 1200, close: vi.fn() }));
  draw.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  vi.stubGlobal('createImageBitmap', decode);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
    () => ({ drawImage: draw, fillRect: vi.fn(), clearRect: vi.fn() }) as unknown as CanvasRenderingContext2D,
  );
  HTMLCanvasElement.prototype.toBlob = function toBlob(done, type) {
    sizes.push([this.width, this.height, String(type)]);
    done(new Blob(['jpg'], { type }));
  };
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const onClose = vi.fn();
function open(props: Partial<PhotoWindowProps> = {}) {
  onClose.mockReset();
  refresh.mockReset();
  render(
    <QueryTestWrapper>
      <ToastProvider>
        <PhotoWindow name="Ana Pérez" onClose={onClose} {...props} />
      </ToastProvider>
    </QueryTestWrapper>,
  );
  return within(screen.getByRole('dialog', { name: 'Cambiar foto' }));
}
const file = (type = 'image/png') => new File(['x'], 'yo.png', { type });
const fileInput = () => document.querySelector('input[type=file]') as HTMLInputElement;
async function choose(f = file()) {
  fireEvent.change(fileInput(), { target: { files: [f] } });
  return screen.findByRole('application', { name: /^Posición de la foto/ });
}
/** What the last drawing took from the image: x, y and side. */
const crop = () => (draw.mock.calls.at(-1) as unknown[]).slice(1, 4) as number[];
const save = () => fireEvent.click(screen.getByRole('button', { name: 'Guardar foto' }));

describe('choosing', () => {
  it('asks the system for a picture, with nothing to save or remove yet', () => {
    const dialog = open();
    expect(fileInput().getAttribute('accept')).toBe('image/png,image/jpeg,image/webp');
    expect(fileInput().hasAttribute('capture')).toBe(false);
    expect(dialog.getByRole('button', { name: 'Elegir foto' })).toBeTruthy();
    expect(dialog.queryByRole('button', { name: 'Quitar' })).toBeNull();
    expect((dialog.getByRole('button', { name: 'Guardar foto' }) as HTMLButtonElement).disabled).toBe(true);
    expect(dialog.getByText('JPG, PNG o WebP. Arrastrala para acomodarla.')).toBeTruthy();
  });

  it('says whose photo it is', () => {
    open({ userId: 'u2', name: 'Bob Díaz' });
    expect(screen.getByText('La foto de Bob Díaz. JPG, PNG o WebP. Arrastrala para acomodarla.')).toBeTruthy();
  });

  it('says it while acting as another person', () => {
    open({ actingAsName: 'Bob Díaz' });
    expect(
      screen.getByText('Estás viendo como Bob Díaz: esta es su foto. JPG, PNG o WebP. Arrastrala para acomodarla.'),
    ).toBeTruthy();
  });

  it('takes a dropped file, with the orientation of the camera', async () => {
    open();
    fireEvent.drop(screen.getByTestId('photo-drop'), { dataTransfer: { files: [file('image/webp')] } });
    await screen.findByRole('application');
    expect(decode).toHaveBeenCalledWith(expect.any(File), { imageOrientation: 'from-image' });
    expect(crop()).toEqual([200, 0, 1200]);
  });

  it.each([
    ['a file of another type', file('application/pdf'), false],
    ['a file that cannot be opened', file(), true],
  ])('refuses %s and sends nothing', async (_name, chosen, broken) => {
    if (broken) decode.mockRejectedValue(new Error('bad'));
    open();
    fireEvent.change(fileInput(), { target: { files: [chosen] } });
    expect((await screen.findByRole('alert')).textContent).toBe(
      'No pudimos abrir ese archivo. Elegí una foto JPG, PNG o WebP.',
    );
    expect(screen.queryByRole('application')).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('keyboard', () => {
  it('starts on «Elegir foto» and goes to the picture once chosen', async () => {
    const dialog = open();
    await waitFor(() => expect(document.activeElement).toBe(dialog.getByRole('button', { name: 'Elegir foto' })));
    const canvas = await choose();
    await waitFor(() => expect(document.activeElement).toBe(canvas));
  });
});

describe('positioning', () => {
  it('moves with the arrows and by dragging, and zooms, never past the edge', async () => {
    open();
    const canvas = await choose();
    fireEvent.keyDown(canvas, { key: 'ArrowRight' });
    expect(crop()[0]).toBeLessThan(200);
    for (let i = 0; i < 40; i++) fireEvent.keyDown(canvas, { key: 'ArrowRight' });
    expect(crop()[0]).toBe(0);
    fireEvent.pointerDown(canvas, { clientX: 100, clientY: 100, pointerId: 1 });
    fireEvent.pointerMove(canvas, { clientX: -900, clientY: 100, pointerId: 1 });
    fireEvent.pointerUp(canvas, { pointerId: 1 });
    expect(crop()[0]).toBe(400);
    fireEvent.change(screen.getByRole('slider', { name: 'Acercar' }), { target: { value: '2' } });
    expect(crop()[2]).toBe(600);
  });
});

describe('saving', () => {
  it('uploads a 512 px JPEG as «file», once, and shows the progress', async () => {
    let answer!: (r: Response) => void;
    fetchMock.mockImplementation(() => new Promise<Response>((r) => (answer = r)));
    open();
    await choose();
    const button = screen.getByRole('button', { name: 'Guardar foto' });
    fireEvent.click(button);
    fireEvent.click(button);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(screen.getByRole('status').textContent).toContain('Subiendo la foto…');
    expect((screen.getByRole('button', { name: 'Subiendo…' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect([url, init.method]).toEqual(['/api/account/photo', 'PUT']);
    const sent = (init.body as FormData).get('file') as File;
    expect([sent.name, sent.type]).toEqual(['foto.jpg', 'image/jpeg']);
    expect(sizes).toEqual([[512, 512, 'image/jpeg']]);
    answer(reply(200, { photoUrl: '/api/v1/users/u1/photo?v=2' }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(refresh).toHaveBeenCalled();
    expect(await screen.findByText('Guardamos la foto.')).toBeTruthy();
  });

  it('never enlarges a small image', async () => {
    decode.mockResolvedValue({ width: 300, height: 400, close: vi.fn() });
    open();
    await choose();
    save();
    await waitFor(() => expect(sizes).toEqual([[300, 300, 'image/jpeg']]));
  });

  it('uploads another person through the administrator route', async () => {
    open({ userId: 'u2', name: 'Bob' });
    await choose();
    save();
    await waitFor(() => expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/setup/users/u2/photo'));
  });

  it.each([
    [400, 'VALIDATION_ERROR', 'No pudimos usar ese archivo. Elegí otra foto.'],
    [401, 'UNAUTHORIZED', 'Tu sesión venció. Iniciá sesión de nuevo.'],
    [403, 'FORBIDDEN', 'No tenés permiso para cambiar la foto.'],
    [404, 'USER_NOT_FOUND', 'Esa persona ya no existe.'],
    [413, 'PAYLOAD_TOO_LARGE', 'La foto es demasiado grande. Elegí una de hasta 5 MB.'],
    [415, 'USER_PHOTO_TYPE_NOT_ALLOWED', 'Ese archivo no es una foto JPG, PNG o WebP.'],
    [422, 'MEDIA_DIMENSIONS_UNREADABLE', 'No pudimos leer las medidas de la foto. Elegí otra.'],
    [500, 'INTERNAL', 'No se pudo guardar la foto. Intentá de nuevo.'],
  ])('says what happened on %i %s and keeps the chosen image', async (status, code, text) => {
    fetchMock.mockImplementation(async () => reply(status, { code, message: 'x' }));
    open();
    await choose();
    save();
    expect((await screen.findByRole('alert')).textContent).toBe(text);
    expect(screen.getByRole('application')).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('a refusal for another person says so', async () => {
    fetchMock.mockImplementation(async () => reply(403, { code: 'FORBIDDEN' }));
    open({ userId: 'u2', name: 'Bob' });
    await choose();
    save();
    expect((await screen.findByRole('alert')).textContent).toBe('No tenés permiso para cambiar la foto de otra persona.');
  });

  it('asks before throwing away a chosen image', async () => {
    open();
    await choose();
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar' }));
    expect(await screen.findByRole('button', { name: 'Descartar' })).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe('removing', () => {
  it('deletes the photo and closes', async () => {
    const dialog = open({ photoUrl: '/api/v1/users/u1/photo?v=1' });
    fireEvent.click(dialog.getByRole('button', { name: 'Quitar' }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(fetchMock.mock.calls[0]).toEqual(['/api/account/photo', { method: 'DELETE' }]);
    expect(refresh).toHaveBeenCalled();
    expect(await screen.findByText('Quitamos la foto.')).toBeTruthy();
  });
});
