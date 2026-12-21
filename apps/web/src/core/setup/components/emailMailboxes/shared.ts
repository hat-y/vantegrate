import type { EmailMailboxDto, EmailMessageDto } from '@vantegrate/api-types';
import type { StatusBadgeStatus } from '@/core/components/ui/StatusBadge';

export const KEY_PATTERN = /^[a-z0-9][a-z0-9-]{0,30}$/;
export const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const MIB = 1024 * 1024;
export const TAB_PREFIX = 'email-mailbox';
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

/** How the mailbox receives mail: direct IMAP reading (working or failing) or forwarding only. */
export function receptionOf(m: EmailMailboxDto): { label: string; status: StatusBadgeStatus } {
  if (m.imap?.enabled) {
    return m.imap.lastError
      ? { label: 'Lectura IMAP con error', status: 'danger' }
      : { label: 'Lectura IMAP activa', status: 'success' };
  }
  return { label: 'Solo reenvío', status: 'neutral' };
}

/** The same state in one word, for the title and the list: «Activa», «Con error» or «Solo reenvío». */
export function receptionBadgeOf(m: EmailMailboxDto): {
  label: string;
  status: StatusBadgeStatus;
} {
  const full = receptionOf(m);
  if (!m.imap?.enabled) return full;
  return {
    label: m.imap.lastError ? "Con error" : "Activa",
    status: full.status,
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

/** Line under the list badge when IMAP is on: the last check, or the error that stopped it. */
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
    ? `Lectura IMAP${when}`
    : "Lectura IMAP · todavía sin revisar";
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

export function resultStatus(m: EmailMessageDto): StatusBadgeStatus {
  return m.result === 'created' ? 'success' : m.confirmationCode ? 'info' : 'neutral';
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
