/**
 * What gets logged from a browser violation report: directive, blocked host and page path. Never
 * query strings, fragments, credentials or script samples (password links carry tokens).
 */

export interface Violation {
  directive: string;
  blocked: string;
  page: string;
}

const MAX_REPORTS = 20;
const MAX_REMEMBERED = 500;
const MAX_PER_MINUTE = 30;

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' ? (value as Record<string, unknown>) : {};

function url(value: unknown): URL | null {
  if (typeof value !== 'string') return null;
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

function blockedHost(value: unknown): string {
  const host = url(value)?.host;
  if (host) return host.slice(0, 100);
  // `inline`, `eval`, `data`, `blob`, `wasm-eval`…
  const keyword = typeof value === 'string' ? value.split(':')[0] : '';
  return /^[a-z-]{1,20}$/.test(keyword) ? keyword : 'other';
}

function violation(directive: unknown, blocked: unknown, page: unknown): Violation | null {
  const name = typeof directive === 'string' ? directive.split(' ')[0] : '';
  const path = url(page)?.pathname;
  if (!/^[a-z-]{1,40}$/.test(name) || !path) return null;
  return { directive: name, blocked: blockedHost(blocked), page: path.slice(0, 200) };
}

/** Both formats: `report-uri` (`{"csp-report":…}`) and the Reporting API (a list). */
export function parseViolations(text: string): Violation[] {
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return [];
  }
  const found = Array.isArray(body)
    ? body.slice(0, MAX_REPORTS).map((item) => {
        const report = record(item);
        const b = record(report.body);
        return report.type === 'csp-violation'
          ? violation(b.effectiveDirective, b.blockedURL, b.documentURL)
          : null;
      })
    : [record(record(body)['csp-report'])].map((r) =>
        violation(r['effective-directive'] || r['violated-directive'], r['blocked-uri'], r['document-uri']),
      );
  return found.filter((v): v is Violation => v !== null);
}

/** One line per distinct violation: bounded memory, and a cap per minute. */
export function createViolationLog() {
  const seen = new Set<string>();
  let windowStart = 0;
  let written = 0;
  return (v: Violation) => {
    const key = `${v.directive} ${v.blocked} ${v.page}`;
    if (seen.has(key)) return;
    const now = Date.now();
    if (now - windowStart >= 60_000) {
      windowStart = now;
      written = 0;
    }
    if (written >= MAX_PER_MINUTE) return;
    written += 1;
    if (seen.size >= MAX_REMEMBERED) seen.delete(seen.values().next().value as string);
    seen.add(key);
    console.warn(JSON.stringify({ event: 'csp-violation', ...v }));
  };
}
