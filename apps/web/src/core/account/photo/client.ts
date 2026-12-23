import type { UserPhotoResponse } from '@vantegrate/api-types';
import { parseError } from '@/core/setup/permissions/client';
import type { SetupApiError } from '@/core/setup/permissions/types';

/** One's own photo without `userId`, else that person's (needs both grants). */
const urlOf = (userId?: string) =>
  userId ? `/api/setup/users/${encodeURIComponent(userId)}/photo` : '/api/account/photo';

async function send(url: string, init: RequestInit): Promise<UserPhotoResponse> {
  const res = await fetch(url, init);
  if (!res.ok) throw await parseError(res);
  return (await res.json()) as UserPhotoResponse;
}

export function uploadPhoto(photo: Blob, userId?: string): Promise<UserPhotoResponse> {
  const form = new FormData();
  form.append('file', photo, 'foto.jpg');
  return send(urlOf(userId), { method: 'PUT', body: form });
}

export const removePhoto = (userId?: string) => send(urlOf(userId), { method: 'DELETE' });

const BY_STATUS: Record<number, string> = {
  400: 'No pudimos usar ese archivo. Elegí otra foto.',
  401: 'Tu sesión venció. Iniciá sesión de nuevo.',
  404: 'Esa persona ya no existe.',
  413: 'La foto es demasiado grande. Elegí una de hasta 5 MB.',
  415: 'Ese archivo no es una foto JPG, PNG o WebP.',
  422: 'No pudimos leer las medidas de la foto. Elegí otra.',
};

/** What a refusal of the photo means, in words. */
export function photoError(err: unknown, otherPerson: boolean, fallback: string): string {
  const status = (err as SetupApiError | null)?.status ?? 0;
  if (status === 403) {
    return otherPerson ? 'No tenés permiso para cambiar la foto de otra persona.' : 'No tenés permiso para cambiar la foto.';
  }
  return BY_STATUS[status] ?? fallback;
}
