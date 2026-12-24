/**
 * Spanish copy for the problem+json errors of the chat API. The backend
 * `detail` is English and never shown to the operator; the HTTP status (and the
 * stable `code` where the status is shared) picks the message.
 */

import { errorCopyForCode } from '@/core/lib/errors/errorCopy';
import { NETWORK_COPY, userMessage } from '@/core/lib/errors/userError';
import { ChatApiError, ChatNetworkError } from './chatApi';

const NETWORK = NETWORK_COPY;

/** Statuses every chat route can answer. */
function common(err: ChatApiError): string | null {
  if (err.status === 401) return 'Tu sesión expiró. Iniciá sesión de nuevo.';
  if (err.status === 403) {
    return err.code === 'MODULE_NOT_LICENSED'
      ? 'El módulo de chat no está habilitado para tu organización.'
      : 'No tenés permiso para hacer esto.';
  }
  if (err.status === 404) return 'La conversación ya no existe.';
  return null;
}

/** `POST /api/chat/conversations/{id}/summarize` (T65, ADR-0001 D60). */
export function summarizeErrorMessage(err: unknown): string {
  if (err instanceof ChatNetworkError) return NETWORK;
  if (!(err instanceof ChatApiError)) return 'No se pudo generar el resumen.';
  // Stopped by the cap of the app: the server says it in Spanish.
  if (err.code === 'AI_APP_CAP_REACHED') return userMessage(err, errorCopyForCode(err.code) as string);
  switch (err.status) {
    case 503:
      return 'El resumen con IA no está configurado. Avisale al administrador.';
    case 502:
      return 'El servicio de IA no respondió bien. Reintentá en un momento.';
    case 504:
      return 'El servicio de IA tardó demasiado en responder. Reintentá en un momento.';
    default:
      return common(err) ?? 'No se pudo generar el resumen.';
  }
}

/** `POST /api/chat/conversations/{id}/assign` (T61, ADR-0001 D54). */
export function assignErrorMessage(err: unknown): string {
  if (err instanceof ChatNetworkError) return NETWORK;
  if (!(err instanceof ChatApiError)) return 'No se pudo asignar la conversación.';
  if (err.status === 404 && err.code === 'USER_NOT_FOUND') return 'Ese usuario ya no existe.';
  if (err.status === 409 && err.code === 'USER_INACTIVE') {
    return 'Ese usuario está desactivado y no puede recibir conversaciones.';
  }
  return common(err) ?? 'No se pudo asignar la conversación.';
}

/** Block or unblock a contact. The backend `detail` is never shown. */
export function blockErrorMessage(err: unknown): string {
  if (err instanceof ChatNetworkError) return NETWORK;
  if (!(err instanceof ChatApiError)) return 'No se pudo actualizar el bloqueo.';
  return common(err) ?? 'No se pudo actualizar el bloqueo.';
}

/** Folder rename, archive, create and reorder in the console. Status only: the body stays hidden. */
export function folderErrorMessage(
  status: number,
  action: 'rename' | 'archive' | 'create' | 'reorder',
): string {
  if (status === 401) return 'Tu sesión expiró. Iniciá sesión de nuevo.';
  if (status === 403) return 'No tenés permiso para cambiar las carpetas.';
  if (status === 404) return 'Esa carpeta ya no existe.';
  return {
    rename: 'No se pudo renombrar la carpeta.',
    archive: 'No se pudo eliminar la carpeta.',
    create: 'No se pudo crear la carpeta.',
    reorder: 'No se pudo reordenar las carpetas.',
  }[action];
}

/** `GET /api/chat/operators` (D63): who the conversation can be assigned to. */
export function operatorsErrorMessage(err: unknown): string {
  if (err instanceof ChatNetworkError) return NETWORK;
  if (!(err instanceof ChatApiError)) return 'No se pudo cargar la lista de operadores.';
  if (err.status === 403 && err.code !== 'MODULE_NOT_LICENSED') {
    return 'No tenés permiso para ver la lista de operadores.';
  }
  return common(err) ?? 'No se pudo cargar la lista de operadores.';
}

/** `POST .../close`, `.../reopen` and `.../discard`. */
export function conversationActionErrorMessage(
  err: unknown,
  action: 'close' | 'reopen' | 'discard',
): string {
  if (err instanceof ChatNetworkError) return NETWORK;
  const failed = {
    close: 'No se pudo cerrar la conversación.',
    reopen: 'No se pudo reabrir la conversación.',
    discard: 'No se pudo descartar el pedido.',
  }[action];
  if (!(err instanceof ChatApiError)) return failed;
  if (err.status === 409) {
    return {
      close: 'La conversación ya está cerrada.',
      reopen: 'La conversación no está cerrada.',
      discard: 'La conversación no tiene un pedido pendiente.',
    }[action];
  }
  return common(err) ?? failed;
}

/** `PATCH /api/chat/display-name/{id}`. */
export function renameErrorMessage(err: unknown): string {
  if (err instanceof ChatNetworkError) return NETWORK;
  if (!(err instanceof ChatApiError)) return 'No se pudo cambiar el nombre.';
  if (err.status === 400) return 'El nombre no es válido: usá entre 1 y 200 caracteres.';
  return common(err) ?? 'No se pudo cambiar el nombre.';
}

/** `PATCH /api/chat/folder/{id}`. */
export function fileErrorMessage(err: unknown): string {
  if (err instanceof ChatNetworkError) return NETWORK;
  if (!(err instanceof ChatApiError)) return 'No se pudo archivar la conversación.';
  return common(err) ?? 'No se pudo archivar la conversación.';
}
