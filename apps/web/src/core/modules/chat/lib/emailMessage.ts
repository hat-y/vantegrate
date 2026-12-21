/**
 * Email conversations of the console (odd/tasks/email-console-channel.md, S3/S4). The backend
 * stores each mail as one inbound message of plain, cleaned text whose first line is the subject.
 */

/** Whether `channel` is the receive-only `Email` («Correo») channel. */
export function isEmailChannel(channel: string | null | undefined): boolean {
  const c = (channel ?? '').trim().toLowerCase();
  return c === 'email' || c === 'mail' || c === 'correo';
}

/** The subject (first line) and the body (the rest, line breaks kept) of a mail message text. */
export function splitEmailText(text: string): { subject: string; body: string } {
  const normalized = text.replace(/\r\n?/g, '\n');
  const at = normalized.indexOf('\n');
  if (at < 0) return { subject: normalized.trim(), body: '' };
  return { subject: normalized.slice(0, at).trim(), body: normalized.slice(at + 1).replace(/^\n+/, '') };
}

/** Shown instead of the reply box: nothing can be answered from the console. */
export const EMAIL_READ_ONLY_COPY = 'Las conversaciones por correo son de solo lectura.';
