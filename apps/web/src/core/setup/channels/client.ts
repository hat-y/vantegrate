import type {
  ChannelIntegrationsDto,
  ChannelLineDto,
  ChannelManualDto,
  ChannelMessageDto,
  ChannelMessagesDto,
  ChannelOperationDto,
  ChannelSitesDto,
  CreateChannelLineRequest,
  UpdateChannelLineRequest,
} from '@vantegrate/api-types';
import { BackendError, parseProblem, safeFieldDetail, type ProblemBody } from '@/core/lib/errors/userError';

export const CHANNELS_QUERY_KEY = ['setup', 'channels'] as const;
/** Apart from the list: a change of a channel does not move its messages. */
export const channelMessagesQueryKey = (id: string) => ['setup', 'channel-messages', id] as const;

/** The sites of a web chat: the list of channels does not carry them. */
export const channelSitesQueryKey = (id: string) => ['setup', 'channel-sites', id] as const;

const URL_BASE = '/api/setup/channels';
const lineUrl = (id: string) => `${URL_BASE}/lines/${encodeURIComponent(id)}`;

export class ChannelApiError extends BackendError {
  /** Spanish text of each rejected member, by JSON pointer. */
  readonly fields: Record<string, string> = {};
  constructor(status: number, body: ProblemBody | null = null) {
    super(status, body);
    this.name = 'ChannelApiError';
    for (const e of (Array.isArray(body?.errors) ? body.errors : []) as { pointer?: unknown; detail?: unknown }[]) {
      if (typeof e?.pointer === 'string' && typeof e.detail === 'string') {
        this.fields[e.pointer] = safeFieldDetail(e.detail);
      }
    }
  }
}

/** Spanish copy of a failed action, chosen by the problem code and status. */
export function channelErrorMessage(err: unknown): string {
  const status = err instanceof ChannelApiError ? err.status : 0;
  const code = err instanceof ChannelApiError ? err.code : null;
  if (code === 'CHANNEL_LINE_BUSY') {
    return 'Ya hay una operación en curso para este canal. Esperá un minuto y volvé a probar.';
  }
  if (code === 'NO_PUBLIC_ADDRESS') {
    return 'Todavía no hay una dirección pública segura para darle a Meta. Avisá a Vantegrate.';
  }
  if (code === 'INTEGRATIONS_NOT_CONFIGURED') {
    return 'Este servidor todavía no puede guardar ni usar claves. Avisá a Vantegrate.';
  }
  if (code === 'DUPLICATE_CHANNEL_LINE') return 'Ese número ya está registrado en un canal.';
  if (status === 401) return 'Tu sesión venció. Iniciá sesión de nuevo.';
  if (status === 403) return 'No tenés permiso para hacer esto en los canales.';
  if (status === 404) return 'Ese canal ya no existe.';
  if (status === 400 || status === 422) return 'Revisá los datos ingresados.';
  if (status === 503) return 'El servidor no está disponible por el momento. Intentá de nuevo.';
  // No answer: a network failure or a timeout on the way.
  if (status === 0 || status === 408 || status === 502 || status === 504) {
    return 'El servidor no respondió a tiempo y no sabemos si quedó hecho. Probá la conexión antes de volver a intentar.';
  }
  return 'No se pudo completar la acción. Intentá de nuevo.';
}

async function request<T>(url: string, method: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, {
      method,
      cache: 'no-store',
      ...(body === undefined
        ? {}
        : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
    });
  } catch {
    throw new ChannelApiError(0);
  }
  if (!res.ok) throw new ChannelApiError(res.status, parseProblem(await res.text().catch(() => '')));
  return (await res.json()) as T;
}

export const fetchChannels = () => request<ChannelIntegrationsDto>(URL_BASE, 'GET');
/** The most the server gives of the latest messages of a line. */
export const CHANNEL_MESSAGES_MAX = 50;
export const fetchChannelMessages = async (id: string): Promise<ChannelMessageDto[]> =>
  (await request<ChannelMessagesDto>(`${lineUrl(id)}/messages?limit=${CHANNEL_MESSAGES_MAX}`, 'GET')).messages;
export const createChannel = (input: CreateChannelLineRequest) =>
  request<ChannelLineDto>(`${URL_BASE}/lines`, 'POST', input);
/** Only the KEY of a credential travels, never a secret. */
export const updateChannel = (id: string, input: UpdateChannelLineRequest) =>
  request<ChannelLineDto>(lineUrl(id), 'PATCH', input);

export const fetchChannelSites = (id: string) => request<ChannelSitesDto>(`${lineUrl(id)}/sites`, 'GET');
/** The whole list, bare hosts: an empty one removes every site. */
export const replaceChannelSites = (id: string, sites: string[]) =>
  request<ChannelSitesDto>(`${lineUrl(id)}/sites`, 'PUT', { sites });

export type ChannelOperation = 'connect' | 'test' | 'disconnect';
export const runChannelOperation = (id: string, operation: ChannelOperation) =>
  request<ChannelOperationDto>(`${lineUrl(id)}/${operation}`, 'POST');
/** The answer holds the verification word: it is shown once and never cached. */
export const connectByHand = (id: string) => request<ChannelManualDto>(`${lineUrl(id)}/manual`, 'POST');
