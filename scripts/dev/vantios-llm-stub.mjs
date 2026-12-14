#!/usr/bin/env node
// Simulated OpenRouter-compatible streaming LLM for the local VantiOS demo (no dependencies).
// Port of apps/web/tests/e2e/rust/vantios-llm-stub.ts. Answers POST /api/v1/chat/completions with SSE:
//   - no tool result after the last user message: a read tool call (arconte.list_docs, valid for the
//     bravik admin catalog);
//   - a tool result present: a Spanish answer in several deltas with small delays, then usage + [DONE].
// Env: VANTIOS_STUB_PORT (default 3961).
import http from 'node:http';

const PORT = Number(process.env.VANTIOS_STUB_PORT ?? 3961);
const ANSWER_DELTAS = [
  '(Modelo simulado) ',
  'Revisé los documentos de Arconte. ',
  'Por ahora no hay documentos con alertas. ',
  'Todo lo que entró está en la mesa de entrada, ',
  'listo para que lo revises ',
  'y lo apruebes cuando quieras.',
];
const DELTA_DELAY_MS = 450;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sse = (v) => `data: ${JSON.stringify(v)}\n\n`;
const usage = {
  choices: [],
  usage: { prompt_tokens: 1000, completion_tokens: 20, prompt_tokens_details: { cached_tokens: 400 } },
};
let calls = 0;

const server = http.createServer((req, res) => {
  if (req.method !== 'POST' || req.url !== '/api/v1/chat/completions') {
    res.writeHead(404).end();
    return;
  }
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', async () => {
    calls += 1;
    let body = {};
    try {
      body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
      /* empty body */
    }
    const messages = body.messages ?? [];
    const lastUser = messages.map((m) => m.role).lastIndexOf('user');
    const afterTool = messages.slice(lastUser + 1).some((m) => m.role === 'tool');
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
    try {
      if (!afterTool) {
        res.write(
          sse({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: `call_demo_${calls}`,
                      type: 'function',
                      function: { name: 'arconte.list_docs', arguments: '{}' },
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
        for (const delta of ANSWER_DELTAS) {
          res.write(sse({ choices: [{ delta: { content: delta } }] }));
          await sleep(DELTA_DELAY_MS);
        }
        res.write(sse({ choices: [{ delta: {}, finish_reason: 'stop' }] }));
      }
      res.write(sse(usage));
      res.write('data: [DONE]\n\n');
    } catch {
      /* client went away */
    }
    res.end();
  });
});

server.listen(PORT, '127.0.0.1', () => console.log(`[vantios-llm-stub] listening on 127.0.0.1:${PORT}`));
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    server.closeAllConnections();
    server.close(() => process.exit(0));
  });
}
