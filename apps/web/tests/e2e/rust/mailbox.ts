import fs from 'node:fs';
import path from 'node:path';

/**
 * The mail the API under test "sent": scripts/e2e/run-e2e.sh starts the mailer crate's SMTP
 * simulator and points the API at it; every message is a JSON file `{from, to, subject, text,
 * html}` in E2E_MAIL_DIR. No real mail server is involved.
 */
export interface SentMail {
  to: string[];
  subject: string;
  text: string;
}

const MAIL_DIR = process.env.E2E_MAIL_DIR ?? '';

export const hasMailbox = (): boolean => MAIL_DIR !== '' && fs.existsSync(MAIL_DIR);

export function mailsTo(email: string): SentMail[] {
  if (!hasMailbox()) return [];
  return fs
    .readdirSync(MAIL_DIR)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .flatMap((f) => {
      try {
        const m = JSON.parse(fs.readFileSync(path.join(MAIL_DIR, f), 'utf8')) as SentMail;
        return m.to?.some((t) => t.toLowerCase() === email.toLowerCase()) ? [m] : [];
      } catch {
        return []; // a file still being written
      }
    });
}

/** Waits until `email` has received `count` messages in total; returns the newest. */
export async function waitForMail(email: string, count: number, timeoutMs = 20_000): Promise<SentMail> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const got = mailsTo(email);
    if (got.length >= count) return got[got.length - 1];
    if (Date.now() > deadline) {
      throw new Error(`expected ${count} mail(s) for ${email}, got ${got.length}`);
    }
    await new Promise((r) => setTimeout(r, 200));
  }
}

/** The link token of a message (what follows `token=` in the text part). */
export function tokenOf(mail: SentMail): string {
  const after = mail.text.split('token=')[1];
  if (!after) throw new Error('no link in the mail');
  return /^[A-Za-z0-9_-]+/.exec(after)?.[0] ?? '';
}
