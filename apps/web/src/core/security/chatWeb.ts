/**
 * The web chat page of a channel (S32) is the only one another site may frame: its
 * `frame-ancestors` comes from the company's authorized sites, and the rest of its policy is
 * enforced, not report-only.
 */
import { CSP_REPORT_PATH } from './csp';

export const CHAT_PAGE_PREFIX = '/chat-web/';
/** The public chat API. Caddy sends it to the API; `next dev` relays it (next.config.ts). */
export const CHAT_API_PATHS = ['/api/chat/channel', '/api/chat/send', '/api/chat/messages'];
/** How the middleware hands the page the channel it read: the API is asked once per page load. */
export const CHAT_CHANNEL_HEADER = 'x-vantegrate-chat-channel';
const CHANNEL_KEY = /^[A-Za-z0-9_-]{1,100}$/;

export const isChannelKey = (value: string) => CHANNEL_KEY.test(value);

/** Hosts are bare names the API validated. Development also serves them over http, on any port. */
export function frameAncestors(sites: string[], development: boolean): string {
  const sources = sites.flatMap((host) =>
    development ? [`https://${host}:*`, `http://${host}:*`] : [`https://${host}`],
  );
  return sources.length ? sources.join(' ') : "'none'";
}

export function chatPagePolicy(nonce: string, development: boolean, ancestors: string): string {
  return [
    "default-src 'none'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${development ? " 'unsafe-eval'" : ''}`,
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com",
    "img-src 'self'",
    "connect-src 'self'",
    "base-uri 'none'",
    "form-action 'self'",
    `frame-ancestors ${ancestors}`,
    `report-uri ${CSP_REPORT_PATH}`,
  ].join('; ');
}
