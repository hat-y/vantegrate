/**
 * Absolute URL for a redirect the browser will follow.
 *
 * Next builds `request.url` from the process hostname. In Docker that is the
 * container id (`HOSTNAME`) and port 3000, and `x-forwarded-proto: https` makes
 * the scheme https, so a redirect becomes `https://<container>:3000/login`.
 * Caddy keeps the browser `Host`. Use that, and the forwarded scheme when the
 * edge set it.
 */
const HOST_RE = /^[A-Za-z0-9.\-_:[\]]{1,255}$/;

export function publicRedirectUrl(
  req: { url: string; headers: { get(name: string): string | null } },
  path: string,
): URL {
  const current = new URL(req.url);
  const host = req.headers.get('host');
  const forwarded = req.headers.get('x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase();
  const proto = forwarded === 'http' || forwarded === 'https' ? forwarded : current.protocol.replace(':', '');
  if (host && HOST_RE.test(host)) return new URL(path, `${proto}://${host}`);
  return new URL(path, current);
}
