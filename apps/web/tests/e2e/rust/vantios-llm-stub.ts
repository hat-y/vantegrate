import http from 'node:http';

/**
 * Tiny OpenRouter-compatible streaming stub for the VantiOS e2e (no dependencies). It answers
 * `POST /api/v1/chat/completions` (the path the backend calls, see backend/tests/vantios_rust/stub.rs)
 * with an SSE stream:
 *   - no tool result in the conversation yet: a tool call `arconte.list_docs`, or `arconte.insights`
 *     ({days: 30}) when the last user message contains "estadísticas";
 *   - a tool result present: a Spanish answer in several deltas with small delays (so streaming is
 *     observable in the browser), then usage and `[DONE]`.
 * The API reaches it through E2E_LLM_STUB_URL / E2E_LLM_STUB_KEY (scripts/e2e/run-e2e.sh).
 */
/** The port of `E2E_LLM_STUB_URL`, so a run can live next to a demo that uses the default one. */
export const STUB_PORT = Number(new URL(process.env.E2E_LLM_STUB_URL || 'http://127.0.0.1:3961').port);
export const ANSWER_DELTAS = [
  'Revisé los documentos de Arconte. ',
  'Por ahora no hay documentos con alertas. ',
  'Todo lo que entró está en la mesa de entrada, ',
  'listo para que lo revises ',
  'y lo apruebes cuando quieras.',
];
export const STATS_DELTAS = [
  'En los últimos 30 días ',
  'Arconte procesó los documentos de tu equipo; ',
  'los números salen del cálculo del servidor.',
];
export const DELTA_DELAY_MS = 450;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const sse = (v: unknown) => `data: ${JSON.stringify(v)}\n\n`;
const usage = {
  choices: [],
  usage: { prompt_tokens: 1000, completion_tokens: 20, prompt_tokens_details: { cached_tokens: 400 } },
};

export interface LlmStub {
  close(): Promise<void>;
  /** Number of completion requests received. */
  calls(): number;
}

export function startLlmStub(port = STUB_PORT): Promise<LlmStub> {
  let calls = 0;
  const server = http.createServer((req, res) => {
    if (req.method !== 'POST' || req.url !== '/api/v1/chat/completions') {
      res.writeHead(404).end();
      return;
    }
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      void (async () => {
        calls += 1;
        let body: { messages?: { role: string; content?: unknown }[] } = {};
        try {
          body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        } catch {
          /* empty body */
        }
        const messages = body.messages ?? [];
        const lastUser = messages.map((m) => m.role).lastIndexOf('user');
        const asked = JSON.stringify(messages[lastUser]?.content ?? '').toLowerCase();
        const stats = asked.includes('estadísticas');
        const afterTool = messages.slice(lastUser + 1).some((m) => m.role === 'tool');
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
        if (!afterTool) {
          res.write(
            sse({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: 'call_e2e_1',
                        type: 'function',
                        function: stats
                          ? { name: 'arconte.insights', arguments: JSON.stringify({ days: 30 }) }
                          : { name: 'arconte.list_docs', arguments: '{}' },
                      },
                    ],
                  },
                },
              ],
            }),
          );
          res.write(sse({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] }));
        } else {
          await sleep(300);
          for (const delta of stats ? STATS_DELTAS : ANSWER_DELTAS) {
            res.write(sse({ choices: [{ delta: { content: delta } }] }));
            await sleep(DELTA_DELAY_MS);
          }
          res.write(sse({ choices: [{ delta: {}, finish_reason: 'stop' }] }));
        }
        res.write(sse(usage));
        res.write('data: [DONE]\n\n');
        res.end();
      })();
    });
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () =>
      resolve({
        calls: () => calls,
        close: () =>
          new Promise<void>((r) => {
            server.closeAllConnections();
            server.close(() => r());
          }),
      }),
    );
  });
}
