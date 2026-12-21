import type {
  EmailImapTestDto,
  EmailImapUpdateRequest,
  EmailMailboxCreateRequest,
  EmailMailboxDto,
  EmailMailboxUpdateRequest,
  EmailMailboxesDto,
  EmailMessageDto,
  EmailMessagesDto,
} from '@vantegrate/api-types';

export const EMAIL_MAILBOXES_QUERY_KEY = ['setup', 'email-mailboxes'] as const;
export const emailMessagesQueryKey = (id: string) =>
  ['setup', 'email-mailboxes', id, 'messages'] as const;

const URL_BASE = '/api/setup/email-mailboxes';

/** One rejected member of a body (`errors[]` of the RFC 9457 problem): JSON pointer + Spanish detail. */
export interface MailboxFieldProblem {
  pointer: string;
  detail: string;
}

export class EmailMailboxApiError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly fields: MailboxFieldProblem[];
  /** The backend's own short message (generic by contract: never a secret). */
  readonly detail?: string;
  constructor(
    message: string,
    status: number,
    code?: string,
    fields: MailboxFieldProblem[] = [],
    detail?: string,
  ) {
    super(message);
    this.name = 'EmailMailboxApiError';
    this.status = status;
    this.code = code;
    this.fields = fields;
    this.detail = detail;
  }
}

/** Spanish copy of a failed action, chosen by the problem code and status. */
export function mailboxErrorMessage(err: unknown): string {
  const status = err instanceof EmailMailboxApiError ? err.status : 0;
  const code = err instanceof EmailMailboxApiError ? err.code : undefined;
  if (code === 'EMAIL_MAILBOX_KEY_TAKEN') return 'Ya tenés una casilla con esa clave. Elegí otra.';
  if (code === 'EMAIL_ADDRESS_TAKEN') return 'Esa dirección ya está en uso por otra casilla.';
  if (code === 'EMAIL_IMAP_NOT_CONFIGURED') {
    return 'Primero guardá el servidor y la credencial de la lectura IMAP.';
  }
  if (status === 403) return 'No tenés permiso para administrar las casillas de correo.';
  if (status === 401) return 'Tu sesión venció. Iniciá sesión de nuevo.';
  if (status === 404) return 'Esa casilla ya no existe.';
  if (status === 400 || status === 422) return 'Revisá los datos ingresados.';
  return 'No se pudo completar la acción. Intentá de nuevo.';
}

async function failure(res: Response): Promise<EmailMailboxApiError> {
  let code: string | undefined;
  let detail: string | undefined;
  const fields: MailboxFieldProblem[] = [];
  try {
    const body = (await res.json()) as { code?: unknown; errors?: unknown };
    if (typeof body.code === 'string') code = body.code;
    const message = (body as { message?: unknown }).message;
    if (typeof message === 'string') detail = message;
    if (Array.isArray(body.errors)) {
      for (const e of body.errors as { pointer?: unknown; detail?: unknown }[]) {
        if (typeof e?.pointer === 'string' && typeof e.detail === 'string') {
          fields.push({ pointer: e.pointer, detail: e.detail });
        }
      }
    }
  } catch {
    // non-JSON body
  }
  return new EmailMailboxApiError(`Error ${res.status}`, res.status, code, fields, detail);
}

const JSON_HEADERS = { 'Content-Type': 'application/json' };

export async function fetchEmailMailboxes(): Promise<EmailMailboxesDto> {
  const res = await fetch(URL_BASE, { cache: 'no-store' });
  if (!res.ok) throw await failure(res);
  return (await res.json()) as EmailMailboxesDto;
}

export async function fetchEmailMessages(id: string): Promise<EmailMessageDto[]> {
  const res = await fetch(`${URL_BASE}/${encodeURIComponent(id)}/messages`, { cache: 'no-store' });
  if (!res.ok) throw await failure(res);
  return ((await res.json()) as EmailMessagesDto).messages;
}

export async function createEmailMailbox(input: EmailMailboxCreateRequest): Promise<EmailMailboxDto> {
  const res = await fetch(URL_BASE, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify(input),
  });
  if (!res.ok) throw await failure(res);
  return (await res.json()) as EmailMailboxDto;
}

export async function updateEmailMailbox(
  id: string,
  input: EmailMailboxUpdateRequest,
): Promise<EmailMailboxDto> {
  const res = await fetch(`${URL_BASE}/${encodeURIComponent(id)}`, {
    method: 'PUT',
    headers: JSON_HEADERS,
    body: JSON.stringify(input),
  });
  if (!res.ok) throw await failure(res);
  return (await res.json()) as EmailMailboxDto;
}

export async function deleteEmailMailbox(id: string): Promise<void> {
  const res = await fetch(`${URL_BASE}/${encodeURIComponent(id)}`, { method: 'DELETE' });
  if (!res.ok) throw await failure(res);
}

/** Turns the direct IMAP reading on or off. Only the KEY of a credential travels, never a secret. */
export async function updateEmailImap(
  id: string,
  input: EmailImapUpdateRequest,
): Promise<EmailMailboxDto> {
  const res = await fetch(`${URL_BASE}/${encodeURIComponent(id)}/imap`, {
    method: 'PUT',
    headers: JSON_HEADERS,
    body: JSON.stringify(input),
  });
  if (!res.ok) throw await failure(res);
  return (await res.json()) as EmailMailboxDto;
}

/** «Probar conexión» with the saved configuration. */
export async function testEmailImap(id: string): Promise<EmailImapTestDto> {
  const res = await fetch(`${URL_BASE}/${encodeURIComponent(id)}/imap/test`, { method: 'POST' });
  if (!res.ok) throw await failure(res);
  return (await res.json()) as EmailImapTestDto;
}
