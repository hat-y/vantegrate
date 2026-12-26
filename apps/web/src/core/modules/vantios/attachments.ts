import type { VantiosAttachmentConfigDto, VantiosAttachmentDto } from '@vantegrate/api-types';
import { SafeError, errorText } from '@/core/lib/errors/userError';

/** The file extensions the Composer offers; the backend checks the real type of the bytes. */
export const ATTACHMENT_EXTENSIONS = ['png', 'jpg', 'jpeg', 'webp', 'pdf', 'docx', 'txt', 'md', 'xlsx', 'csv'] as const;

const MIB = 1024 * 1024;

export const TYPE_HELP =
  'solo se aceptan imágenes (PNG, JPEG, WebP), PDF, Word (.docx), Excel (.xlsx), CSV y texto (.txt, .md).';

/** `1,2 MB`, `340 KB`, `12 B` (Argentine decimal comma, one decimal at most). */
export function formatSize(bytes: number): string {
  const one = (n: number) => n.toLocaleString('es-AR', { maximumFractionDigits: 1 });
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < MIB) return `${one(bytes / 1024)} KB`;
  return `${one(bytes / MIB)} MB`;
}

export function extensionOf(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot < 0 ? '' : name.slice(dot + 1).toLowerCase();
}

/**
 * What the browser can already tell before uploading: the extension and the size. The server
 * decides on the bytes and answers 415 / 413 with its own Spanish message.
 */
export function validateFile(file: { name: string; size: number }, maxMb: number): string | null {
  if (extensionOf(file.name) === 'xls') {
    return `«${file.name}» es del formato viejo (.xls). Abrilo, guardalo como .xlsx y volvé a adjuntarlo.`;
  }
  if (!(ATTACHMENT_EXTENSIONS as readonly string[]).includes(extensionOf(file.name))) {
    return `«${file.name}» no se puede adjuntar: ${TYPE_HELP}`;
  }
  if (file.size === 0) return `«${file.name}» está vacío.`;
  if (file.size > maxMb * MIB) {
    return `«${file.name}» pesa ${formatSize(file.size)} y el máximo es ${maxMb} MB.`;
  }
  return null;
}

async function problemDetail(res: Response, fallback: string): Promise<string> {
  try {
    const body = (await res.json()) as { detail?: string; code?: string };
    return errorText({ status: res.status, code: body.code, detail: body.detail, fallback });
  } catch {
    return fallback;
  }
}

/** `GET /api/ai/attachments/config`; `null` when it cannot be read (the button stays hidden). */
export async function fetchAttachmentConfig(): Promise<VantiosAttachmentConfigDto | null> {
  try {
    const res = await fetch('/api/ai/attachments/config');
    if (!res.ok) return null;
    return (await res.json()) as VantiosAttachmentConfigDto;
  } catch {
    return null;
  }
}

export class UploadError extends SafeError {}

/** Uploads one file into the conversation; throws an `UploadError` with a message in Spanish. */
export async function uploadAttachment(
  threadId: string,
  file: File,
  signal?: AbortSignal,
): Promise<VantiosAttachmentDto> {
  const form = new FormData();
  form.append('file', file, file.name);
  let res: Response;
  try {
    res = await fetch(`/api/ai/threads/${encodeURIComponent(threadId)}/attachments`, {
      method: 'POST',
      body: form,
      signal,
    });
  } catch {
    throw new UploadError('No se pudo subir el archivo. Revisá tu conexión y probá de nuevo.');
  }
  if (!res.ok) {
    throw new UploadError(await problemDetail(res, 'No se pudo subir el archivo. Probá de nuevo.'));
  }
  return (await res.json()) as VantiosAttachmentDto;
}

/** Best effort: the chip is gone for the person whatever the server answers. */
export async function deleteAttachment(id: string): Promise<void> {
  try {
    await fetch(`/api/ai/attachments/${encodeURIComponent(id)}`, { method: 'DELETE' });
  } catch {
    // The server removes unsent files with their conversation.
  }
}
