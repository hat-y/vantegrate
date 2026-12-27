import type {
  ChannelCredentialStatusDto,
  ChannelFiguresDto,
  ChannelLineDto,
} from '@vantegrate/api-types';
import type { StatusBadgeStatus } from '@/core/components/ui/StatusBadge';
import { readableSite } from '@/core/setup/channels/sites';

export const CHANNELS_HREF = '/setup/sellium/canales';
export const ASSISTANT_HREF = '/setup/agentes/general';

export type Responder = 'assistant' | 'people';
export type ChannelKey = 'accessKey' | 'appSecret';

/** Which keys the company has stored for the channels that name none of their own. */
export type CompanyKeys = Record<ChannelKey, boolean>;

export type Channel = ChannelLineDto & { figures: ChannelFiguresDto };

export const companyKeys = (credentials: ChannelCredentialStatusDto[]): CompanyKeys => {
  const stored = (kind: string) => credentials.some((c) => c.kind === kind && c.configured);
  return { accessKey: stored('access_token'), appSecret: stored('app_secret') };
};

export const withFigures = (line: ChannelLineDto, figures: ChannelFiguresDto[]): Channel => ({
  ...line,
  figures: figures.find((f) => f.lineId === line.id) ?? {
    lineId: line.id,
    conversationsThisMonth: 0,
    answeredByAssistant: 0,
    answeredByPerson: 0,
    unanswered: 0,
  },
});

export const KEY_FIELDS = {
  accessKey: 'accessTokenCredential',
  appSecret: 'appSecretCredential',
} as const;

export const isWhatsApp = (c: ChannelLineDto) => c.channel === 'Whatsapp';
export const isWeb = (c: ChannelLineDto) => c.channel === 'Web';

export const NO_SITE = 'Falta agregar tu sitio';

/** The first site of a web chat, readable, and how many more there are. */
export const siteAddress = (sites: string[]) =>
  sites.length ? `${readableSite(sites[0]!)}${sites.length > 1 ? ` +${sites.length - 1}` : ''}` : '';

/** The line a company pastes in its site. The host is the one this screen is served from: its own. */
export const chatSnippet = (c: ChannelLineDto) =>
  `<script src="${window.location.origin}/chat-web.js" data-canal="${c.externalLineId}" async></script>`;

const TYPE_LABELS: Record<string, string> = { Whatsapp: 'WhatsApp', Web: 'Chat web' };
export const typeLabel = (c: ChannelLineDto) => TYPE_LABELS[c.channel] ?? c.channel;

export const RESPONDER_LABELS: Record<Responder, string> = {
  assistant: 'El asistente',
  people: 'Solo personas',
};
export const responderLabel = (c: ChannelLineDto) => RESPONDER_LABELS[c.responder as Responder] ?? c.responder;

export type ChannelState = 'rejected' | 'unconfirmed' | 'pending' | 'working' | 'off';

/** Listed in the order a list shows them: what needs a person first. */
export const CHANNEL_STATES: Record<ChannelState, { label: string; status: StatusBadgeStatus }> = {
  rejected: { label: 'No puede contestar', status: 'danger' },
  unconfirmed: { label: 'Sin confirmar', status: 'warning' },
  pending: { label: 'Falta conectar', status: 'warning' },
  working: { label: 'Funcionando', status: 'primary' },
  off: { label: 'Desconectado', status: 'neutral' },
};

export const channelState = (c: ChannelLineDto): ChannelState => {
  if (!c.isActive) return 'off';
  if (c.state === 'working' || c.state === 'rejected') return c.state;
  return c.connectionUnconfirmed ? 'unconfirmed' : 'pending';
};

/** What is left to load before a WhatsApp channel can be connected, in the order it is loaded. */
export function missingForWhatsApp(c: ChannelLineDto, company: CompanyKeys) {
  return [
    !c.accountId && ({ window: 'ids', what: 'la cuenta de WhatsApp' } as const),
    !c.accessTokenCredential && !company.accessKey && ({ window: 'accessKey', what: 'la clave de acceso' } as const),
    !c.appSecretCredential && !company.appSecret && ({ window: 'appSecret', what: 'el secreto de la app' } as const),
  ].filter((v) => v !== false);
}
