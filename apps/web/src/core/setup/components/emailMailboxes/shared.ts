import type { EmailMailboxDto, EmailMessageDto } from '@vantegrate/api-types';
import type { StatusBadgeStatus } from '@/core/components/ui/StatusBadge';

export const KEY_PATTERN = /^[a-z0-9][a-z0-9-]{0,30}$/;
export const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const MIB = 1024 * 1024;
export const CHANNEL_PAGE_HREF = '/setup/administracion/correo';
export const ARCONTE_CHANNELS_HREF = '/setup/arconte/canales';
export const EXTERNAL_CREDENTIALS_HREF = '/setup/administracion/credenciales-externas';

/** Where the attachments of a mailbox go. Today only Arconte; the list grows with new destinations. */
export const PURPOSES = [{ value: 'arconte', label: 'Arconte' }] as const;
export const purposeLabel = (value: string) =>
  PURPOSES.find((p) => p.value === value)?.label ?? value;

const dateTimeFormat = new Intl.DateTimeFormat('es-AR', {
  timeZone: 'America/Argentina/Buenos_Aires',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});
export const formatInstant = (iso: string) => dateTimeFormat.format(new Date(iso));

/** Megabytes as shown to people: «4 MB», «0,5 MB». */
export function formatMegabytes(bytes: number): string {
  return `${new Intl.NumberFormat('es-AR', { maximumFractionDigits: 2 }).format(bytes / MIB)} MB`;
}

export type MailboxState = 'failing' | 'confirm' | 'noaddress' | 'waiting' | 'receiving' | 'unknown';

/** Listed in the order a list shows them: what needs a person first. */
export const MAILBOX_STATES: Record<MailboxState, { label: string; status: StatusBadgeStatus }> = {
  failing: { label: 'No conecta', status: 'danger' },
  confirm: { label: 'Falta confirmar', status: 'warning' },
  noaddress: { label: 'Sin dirección', status: 'warning' },
  receiving: { label: 'Recibiendo', status: 'primary' },
  waiting: { label: 'Sin correos', status: 'neutral' },
  unknown: { label: 'Sin datos', status: 'neutral' },
};

/** `messages` is newest first, and `undefined` when it could not be loaded. */
export function mailboxState(m: EmailMailboxDto, messages: EmailMessageDto[] | undefined): MailboxState {
  if (m.imap?.enabled && m.imap.lastError) return 'failing';
  // Anything received after the confirmation means the forwarding already works.
  if (messages?.[0]?.confirmationCode) return 'confirm';
  if (!m.aliasAddress && !m.imap?.enabled) return 'noaddress';
  if (!messages) return 'unknown';
  return messages.length === 0 ? 'waiting' : 'receiving';
}

const STATE_ORDER = Object.keys(MAILBOX_STATES);
export const stateRank = (state: MailboxState) => STATE_ORDER.indexOf(state);

const zoned = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Argentina/Buenos_Aires',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});
const clock = new Intl.DateTimeFormat('es-AR', {
  timeZone: 'America/Argentina/Buenos_Aires',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

/** «Hoy, 10:24», «Ayer, 09:15» or «19/12, 12:40» (with the year when it is another one). */
export function shortInstant(iso: string, now: number = Date.now()): string {
  const date = new Date(iso);
  const day = zoned.format(date);
  const time = clock.format(date);
  if (day === zoned.format(now)) return `Hoy, ${time}`;
  if (day === zoned.format(now - 86_400_000)) return `Ayer, ${time}`;
  const [year, month, dayOfMonth] = day.split('-');
  const suffix = year === zoned.format(now).slice(0, 4) ? '' : `/${year}`;
  return `${dayOfMonth}/${month}${suffix}, ${time}`;
}

/** For a narrow column: the time today, the day otherwise. */
export const briefInstant = (iso: string, now: number = Date.now()) =>
  shortInstant(iso, now).replace(/^Hoy, |, \d\d:\d\d$/, '');

/** The API returns only the newest mails of a mailbox. */
const MESSAGES_PER_MAILBOX = 50;

/** What arrived this month (Buenos Aires). `partial`: older mails of the month were not returned. */
export function monthStats(messages: EmailMessageDto[], now: number = Date.now()) {
  const month = zoned.format(now).slice(0, 7);
  const thisMonth = messages.filter((m) => zoned.format(new Date(m.receivedAt)).startsWith(month));
  const ignored = thisMonth.filter((m) => m.result !== 'created' && !m.confirmationCode);
  const noAttachments = ignored.filter((m) => m.reason === 'NO_VALID_ATTACHMENTS').length;
  return {
    documents: thisMonth.reduce((n, m) => n + m.documentsCreated, 0),
    noAttachments,
    notTaken: ignored.length - noAttachments,
    partial: messages.length >= MESSAGES_PER_MAILBOX && thisMonth.length === messages.length,
  };
}

/** «hace 1 min», «hace 3 h», «hace 2 d» for an instant in the past. */
export function relativeAgo(iso: string, now: number = Date.now()): string {
  const minutes = Math.max(
    0,
    Math.floor((now - new Date(iso).getTime()) / 60_000),
  );
  if (minutes < 60) return `hace ${Math.max(1, minutes)} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `hace ${hours} h`;
  return `hace ${Math.floor(hours / 24)} d`;
}

/** Line under the list badge when direct reading is on: the last check, or the error that stopped it. */
export function imapListNote(
  m: EmailMailboxDto,
  now: number = Date.now(),
): string | null {
  const imap = m.imap;
  if (!imap?.enabled) return null;
  const when = imap.lastPolledAt
    ? ` · revisó ${relativeAgo(imap.lastPolledAt, now)}`
    : "";
  if (imap.lastError) return `${imap.lastError.replace(/\.$/, "")}${when}`;
  return imap.lastPolledAt
    ? `Lectura directa${when}`
    : "Lectura directa · todavía sin revisar";
}

const REASON_COPY: Record<string, string> = {
  MODULE_NOT_LICENSED: 'Arconte no está habilitado para tu organización.',
  EMAIL_INTAKE_DISABLED: 'El ingreso por correo de Arconte está apagado.',
  NO_VALID_ATTACHMENTS: 'No traía adjuntos que se pudieran leer.',
  FORWARDING_CONFIRMATION: 'Confirmación de reenvío: no va a Arconte.',
};

const DISCARD_COPY: Record<string, string> = {
  ARCONTE_FILE_TYPE_NOT_SUPPORTED: 'tipo de archivo no admitido',
  ARCONTE_FILE_TOO_LARGE: 'archivo demasiado grande',
  ARCONTE_FILE_EMPTY: 'archivo vacío',
  EMAIL_TOO_MANY_ATTACHMENTS: 'superó el máximo de adjuntos',
};

export function resultLine(m: EmailMessageDto): string {
  if (m.result === 'created') {
    const n = m.documentsCreated;
    return `${n} ${n === 1 ? 'documento enviado' : 'documentos enviados'} a Arconte`;
  }
  if (m.confirmationCode) return 'Confirmación de reenvío: no va a Arconte';
  return (m.reason && REASON_COPY[m.reason]) || 'No se tomó ningún adjunto';
}

export type MailOutcome = 'arconte' | 'empty' | 'confirmation' | 'rejected';

export const MAIL_OUTCOMES: Record<MailOutcome, { label: string; status: StatusBadgeStatus }> = {
  arconte: { label: 'En Arconte', status: 'primary' },
  empty: { label: 'Sin adjuntos', status: 'neutral' },
  confirmation: { label: 'Confirmación', status: 'info' },
  rejected: { label: 'No entró', status: 'neutral' },
};

export function outcomeOf(m: EmailMessageDto): MailOutcome {
  if (m.result === 'created') return 'arconte';
  if (m.confirmationCode) return 'confirmation';
  return m.reason === 'NO_VALID_ATTACHMENTS' ? 'empty' : 'rejected';
}

export function discardedLine(m: EmailMessageDto): string | null {
  if (m.discarded.length === 0) return null;
  const reasons = [...new Set(m.discarded.map((d) => DISCARD_COPY[d.code] ?? 'descartado'))];
  return `${m.discarded.length} ${m.discarded.length === 1 ? 'adjunto descartado' : 'adjuntos descartados'}: ${reasons.join(', ')}.`;
}

/** Copies `text` to the clipboard; resolves `false` when the browser refuses. */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}
