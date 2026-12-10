import type { StubReply, StubRequest } from '@/core/lib/backend/__tests__/stubServer';

export const HOST = 'sapsa.localhost:3000';

/** typeshare `LoginResponse` / `RefreshResponse` shaped payloads. */
export function loginBody(access = 'access-1', refresh = 'refresh-1') {
  return { token: access, accessToken: access, refreshToken: refresh, expiresIn: 900 };
}
export function refreshBody(access: string, refresh: string) {
  return { accessToken: access, refreshToken: refresh, expiresIn: 900 };
}

export function json(status: number, body: unknown, headers: Record<string, string> = {}): StubReply {
  return { status, body: JSON.stringify(body), headers };
}

export function problem(status: number, code: string, detail: string, headers: Record<string, string> = {}): StubReply {
  return {
    status,
    headers: { 'content-type': 'application/problem+json', ...headers },
    body: JSON.stringify({ title: detail, status, detail, code }),
  };
}

export function req(
  path: string,
  opts: { method?: string; cookie?: string; body?: unknown; headers?: Record<string, string> } = {},
): Request {
  return new Request(`http://localhost:3000${path}`, {
    method: opts.method ?? 'GET',
    headers: {
      host: HOST,
      ...(opts.headers ?? {}),
      ...(opts.cookie ? { cookie: opts.cookie } : {}),
      ...(opts.body !== undefined ? { 'content-type': 'application/json' } : {}),
    },
    ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
  });
}

export function calls(requests: StubRequest[], url: string): StubRequest[] {
  return requests.filter((r) => r.url === url);
}

/** Every `Set-Cookie` of a response as `name -> {value, maxAge}`. */
export function setCookies(res: Response): Record<string, { value: string; maxAge?: number; httpOnly: boolean }> {
  const out: Record<string, { value: string; maxAge?: number; httpOnly: boolean }> = {};
  for (const line of res.headers.getSetCookie()) {
    const [pair, ...attrs] = line.split(';').map((s) => s.trim());
    const eq = pair.indexOf('=');
    const maxAge = attrs.find((a) => a.toLowerCase().startsWith('max-age='));
    out[pair.slice(0, eq)] = {
      value: decodeURIComponent(pair.slice(eq + 1)),
      maxAge: maxAge ? Number(maxAge.split('=')[1]) : undefined,
      httpOnly: attrs.some((a) => a.toLowerCase() === 'httponly'),
    };
  }
  return out;
}
