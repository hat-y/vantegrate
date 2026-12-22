/**
 * Whether a text is Spanish written for people, with nothing internal in it. It is a safety gate:
 * a doubtful text is rejected and the caller shows its own copy instead.
 */
const MAX_LENGTH = 400;

// «…» holds the person's own data (a file or folder name), so it is not checked.
const QUOTED = /«[^«»]*»/g;
// The example host of the mailbox form: «(por ejemplo imap.gmail.com)».
const EXAMPLE_HOST = /\(por ejemplo (?:imap|smtp|mail)(?:\.[a-z0-9-]+)+\)/g;

const INTERNAL: RegExp[] = [
  /[{}<>[\]`\\|]/, // JSON, markup, code
  /\n\s*at\s|:\d+:\d+/, // stack trace
  /https?:\/\/\S*[\p{L}\p{N}]/iu,
  /\b\d{1,3}(\.\d{1,3}){3}\b/,
  /\b(?=[\w.-]*[a-z])[\w.-]+:\d{2,5}\b/i, // host:port
  /\bHTTP\b|\b[Hh]ttp\s*\d/,
  /\b(GET|POST|PUT|PATCH|DELETE)\b|(^|[\s(])\/[a-z]/, // method or route
  /[\p{L}\p{N}]_[\p{L}\p{N}]/u, // snake_case and ERROR_CODES
  /(?<![\p{L}\p{N}])\p{Ll}+\p{Lu}\p{L}*/u, // camelCase
  /(?<![\p{L}\p{N}@._-])[a-z]{2,}\.[a-z]{2,}(?![\p{L}\p{N}_])(?![\w.-]*@)/u, // dotted.identifier
  /[a-z]+(Error|Exception)\b/,
  /\bJSON\b|content-type|multipart/i,
  /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-/i,
  /n8n|openrouter|openai|anthropic|postgres|sqlx|serde/i,
];

const ENGLISH =
  /(?<!\p{L})(the|is|are|was|be|of|to|at|and|or|with|for|not|must|cannot|can|than|per|only|such|already|invalid|missing|unknown|found|failed|required|unexpected|request|send)(?!\p{L})/iu;

const SPANISH =
  /[áéíóúñ¿¡]|(?<!\p{L})(el|la|los|las|un|una|de|del|que|no|ya|se|es|en|con|por|para|su|tu|te|ese|esa|este|esta|al|sin|hay|debe|solo|falta|demasiad[oa]s?)(?!\p{L})/iu;

export function isPlainSpanish(text: string): boolean {
  const value = text.trim();
  if (!value || value.length > MAX_LENGTH) return false;
  const checked = value.replace(QUOTED, '«»').replace(EXAMPLE_HOST, '');
  return SPANISH.test(checked) && !ENGLISH.test(checked) && !INTERNAL.some((r) => r.test(checked));
}
