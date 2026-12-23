/** The pictures of a product, through the BFF. */

import type { ProductMediaDto } from '@vantegrate/api-types';

/** What the server accepts (`MEDIA_CONTENT_TYPES`, `MEDIA_MAX_BYTES`): it stays the judge. */
export const PICTURE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif'];
export const PICTURE_MAX_BYTES = 5 * 1024 * 1024;

export const pictureUrl = (id: string) => `/api/pictures/${encodeURIComponent(id)}`;
const ofProduct = (productId: string) => `/api/products/${encodeURIComponent(productId)}/pictures`;

export class PictureError extends Error {
  constructor(readonly status: number) {
    super(`pictures: ${status}`);
  }
}

async function send(url: string, method: string): Promise<Response> {
  const res = await fetch(url, { method });
  if (!res.ok) throw new PictureError(res.status);
  return res;
}

export async function listPictures(productId: string): Promise<string[]> {
  const res = await send(ofProduct(productId), 'GET');
  return ((await res.json()) as ProductMediaDto[]).map((picture) => picture.id);
}

export const removePicture = (id: string) => send(pictureUrl(id), 'DELETE');
export const makeMainPicture = (id: string) => send(`${pictureUrl(id)}/main`, 'POST');

/** Why the chosen file is not even sent; `null` when it can be. */
export function fileProblem(file: File): string | null {
  if (!PICTURE_TYPES.includes(file.type)) return 'No es una foto. Usá JPG, PNG, WebP, GIF o AVIF.';
  if (file.size === 0) return 'El archivo está vacío.';
  if (file.size > PICTURE_MAX_BYTES) return 'Supera los 5 MB. Elegí una más chica.';
  return null;
}

const REFUSED: Record<number, string> = {
  0: 'No se pudo subir. Revisá tu conexión.',
  401: 'Tu sesión venció. Iniciá sesión de nuevo.',
  403: 'No tenés permiso para cambiar las fotos.',
  404: 'Este producto ya no existe.',
  413: 'Supera los 5 MB. Elegí una más chica.',
  415: 'El archivo no es una imagen válida.',
  422: 'No pudimos leer la imagen. Elegí otra.',
  503: 'No se pueden subir fotos en este momento. Avisale a un administrador.',
};

/** `fetch` cannot report upload progress. */
export function uploadPicture(productId: string, file: File, onProgress: (percent: number) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const form = new FormData();
    form.append('file', file, file.name);
    xhr.open('POST', ofProduct(productId));
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && e.total > 0) onProgress(Math.round((e.loaded / e.total) * 100));
    };
    xhr.onerror = () => reject(new PictureError(0));
    xhr.onload = () =>
      xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new PictureError(xhr.status));
    xhr.send(form);
  });
}

export function uploadProblem(err: unknown): string {
  const status = err instanceof PictureError ? err.status : 0;
  return REFUSED[status] ?? 'No se pudo subir. Intentá de nuevo.';
}
