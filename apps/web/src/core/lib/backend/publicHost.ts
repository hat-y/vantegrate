/**
 * Public host of the incoming browser request.
 *
 * The Rust backend resolves the tenant ONLY from the `Host` subdomain
 * (ADR-0001 D5, `sapsa.vantegrate.com`) and ignores `X-Forwarded-Host`.
 * Every BFF -> backend call therefore has to send the host the browser used.
 *
 * Trust assumption: `X-Forwarded-Host` is client-controlled unless a
 * reverse proxy in front of Next overwrites it. It is honored ONLY when
 * the deployment sets `TRUST_FORWARDED_HOST=true`, which asserts that every
 * request reaches Next through a proxy that strips/overwrites that header.
 * Otherwise a client could pick another tenant by spoofing it. Without the
 * flag the plain `Host` header is used.
 *
 * A value that is not a plausible host (whitespace, control characters,
 * path/userinfo separators, > 255 chars) yields `null`: the caller sends no
 * override and the backend fails closed with `TENANT_NOT_FOUND`.
 */

const HOST_RE = /^[A-Za-z0-9.\-_:[\]]{1,255}$/;

export function resolvePublicHost(headers: Headers): string | null {
  let raw: string | null = null;
  if (process.env.TRUST_FORWARDED_HOST === 'true') {
    const forwarded = headers.get('x-forwarded-host');
    if (forwarded) raw = forwarded.split(',')[0].trim();
  }
  if (!raw) raw = headers.get('host');
  if (!raw) return null;
  return HOST_RE.test(raw) ? raw : null;
}
