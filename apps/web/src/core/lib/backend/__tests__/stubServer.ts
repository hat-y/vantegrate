import http from 'node:http';
import type { AddressInfo } from 'node:net';

export interface StubRequest {
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
  body: string;
}

export interface StubReply {
  status?: number;
  headers?: Record<string, string>;
  body?: string;
}

/**
 * Real local HTTP server standing in for the Rust backend. Records every
 * request exactly as it arrived on the wire (including the `Host` header)
 * and answers with the configured reply.
 */
export async function startStubBackend(
  reply: StubReply | ((req: StubRequest) => StubReply) = {},
): Promise<{
  url: string;
  requests: StubRequest[];
  close: () => Promise<void>;
}> {
  const requests: StubRequest[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const seen: StubRequest = {
        method: req.method ?? '',
        url: req.url ?? '',
        headers: req.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      };
      requests.push(seen);
      const r = typeof reply === 'function' ? reply(seen) : reply;
      res.writeHead(r.status ?? 200, {
        'content-type': 'application/json',
        ...(r.headers ?? {}),
      });
      res.end(r.status === 204 ? undefined : (r.body ?? '{}'));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
