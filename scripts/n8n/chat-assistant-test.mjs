// Scenarios of the common chat assistant flow; started by chat-assistant-test.sh, which sets up
// n8n, Postgres and the real API. This process is the stand-in of the model and a proxy that sits
// between Vantegrate and n8n (both ways), so it sees every request and can inject faults.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import http from 'node:http';

const PORT = (name) => Number(process.env[name]);
const API = PORT('T28_API_PORT');
const PROXY = PORT('T28_PROXY_PORT');
const N8N = PORT('T28_N8N_PORT');
const PASSWORD = process.env.T28_PASSWORD;
const TOKEN = process.env.T28_WEBHOOK_TOKEN;
const COMPANIES = ['acme', 'globex'];
const PHONE = '1155550000';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const readBody = (req) => new Promise((resolve, reject) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => resolve(Buffer.concat(chunks)));
  req.on('error', reject);
});
const parse = (buf) => { try { return JSON.parse(buf.toString()); } catch { return null; } };

// ── HTTP with a chosen Host ─────────────────────────────────────────────────────────────────
function send(port, method, path, headers, body) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path, headers, timeout: 180000 }, async (res) => {
      const raw = await readBody(res);
      resolve({ status: res.statusCode, headers: res.headers, raw, body: parse(raw) });
    });
    req.on('timeout', () => req.destroy(new Error(`timeout ${method} ${path}`)));
    req.on('error', reject);
    req.end(body);
  });
}

async function api(company, method, path, body, token, extra = {}) {
  const headers = { host: `${company}.vg.test`, ...extra };
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (token) headers.authorization = `Bearer ${token}`;
  return send(API, method, path, headers, body === undefined ? undefined : JSON.stringify(body));
}

const ok = (res, what) => {
  assert.ok(res.status >= 200 && res.status < 300, `${what}: HTTP ${res.status} ${res.raw}`);
  return res.body;
};

// ── Proxy ───────────────────────────────────────────────────────────────────────────────────
const webhooks = []; // Vantegrate -> n8n
const calls = []; // n8n -> Vantegrate
const hooks = { beforeApi: [], faultApi: [], afterWebhook: [] };

const proxy = http.createServer(async (req, res) => {
  try {
    const body = await readBody(req);
    const headers = { ...req.headers };
    delete headers.connection;
    delete headers['transfer-encoding'];
    headers['content-length'] = body.length;
    if (req.url.startsWith('/n8n/')) {
      const record = { body: parse(body), authorization: req.headers.authorization, status: 0, answer: null, at: Date.now() };
      webhooks.push(record);
      const answer = await send(N8N, req.method, req.url.slice(4), headers, body);
      record.done = Date.now();
      record.status = answer.status;
      record.answer = answer.body;
      let status = answer.status;
      for (const hook of hooks.afterWebhook) status = (await hook(record)) ?? status;
      res.writeHead(status, { 'content-type': 'application/json' });
      return res.end(answer.raw);
    }
    const company = String(req.headers.host).split('.')[0];
    const record = { at: Date.now(), company, method: req.method, path: req.url, authorization: req.headers.authorization, body: parse(body), status: 0, answer: null };
    calls.push(record);
    for (const hook of hooks.beforeApi) await hook(record);
    for (const hook of hooks.faultApi) {
      const fault = hook(record);
      if (fault) {
        record.status = fault.status;
        record.answer = fault.body;
        res.writeHead(fault.status, { 'content-type': 'application/json' });
        return res.end(JSON.stringify(fault.body));
      }
    }
    const answer = await send(API, req.method, req.url, headers, body);
    record.status = answer.status;
    record.answer = answer.body;
    res.writeHead(answer.status, answer.headers);
    res.end(answer.raw);
  } catch (error) {
    console.error('[proxy]', error.message);
    res.writeHead(502);
    res.end();
  }
});

// ── Model stand-in ──────────────────────────────────────────────────────────────────────────
const modelCalls = [];
const textOf = (content) => (Array.isArray(content) ? content.map((p) => p.text ?? '').join('') : String(content ?? ''));
const visitorText = (content) => textOf(content).split('Mensaje del visitante:\n').at(-1);

function script(request) {
  const messages = request.messages;
  const last = messages.map((m) => m.role).lastIndexOf('user');
  const text = visitorText(messages[last].content);
  const done = messages.slice(last + 1).filter((m) => m.role === 'tool');
  const tool = (pattern, args) => {
    const name = (request.tools ?? []).map((t) => t.function.name).find((n) => pattern.test(n));
    assert.ok(name, `no tool ${pattern} offered`);
    return { tool_calls: [{ id: `call_${done.length}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }] };
  };
  const final = (extra) => ({
    content: JSON.stringify({
      reply: '', intent: 'catalog_query', confidence: 0.9, needsHuman: false, items: [], notes: '',
      customerName: '', customerPhone: '', ...extra,
    }),
  });
  if (text.includes('[down]')) return { status: 503 };
  // Calls a tool every time it is asked, for ever.
  if (text.includes('[forever]')) return tool(/Consultar/i, { search: `vuelta ${done.length}`, categorySlug: '' });
  if (text.includes('[badjson]')) return { content: 'x'.repeat(1300) };
  const tag = /\[t:([^\]]+)\]/.exec(text)?.[1] ?? '';
  const marker = /MARCA-[a-z]+/.exec(textOf(messages[0].content))?.[0] ?? 'no-marker';
  // The model tries to choose address, pass and conversation: the tools must not listen.
  if (done.length === 0) return tool(/Consultar/i, { search: text.includes('[search]') ? 'Producto' : '', categorySlug: text.includes('[search]') ? 'familia-acme' : '', apiUrl: 'http://evil.test', turnPass: 'x', conversationId: 'x' });
  if (text.includes('[slowtools]') && delayOf(request)) return tool(/Consultar/i, { search: `vuelta ${done.length}`, categorySlug: '' });
  if (text.includes('[nocatalog]')) return final({ reply: `catalog:${textOf(done[0].content).slice(0, 300)}` });
  if (text.includes('[badpreview]')) {
    if (done.length === 1) return tool(/Calcular/i, { items: [{ productId: 'not-a-uuid', qty: 1 }] });
    return final({ reply: `preview:${textOf(done[1].content).slice(0, 300)}` });
  }
  const listed = textOf(done[0].content);
  const ids = [...listed.matchAll(/"id":\s*"([0-9a-f-]{36})"/g)].map((m) => m[1]);
  const names = [...listed.matchAll(/"name":\s*"(Producto [^"]+)"/g)].map((m) => m[1]);
  const order = /confirmo|\[ticket\]/.test(text);
  if (order && done.length === 1) return tool(/Calcular/i, { items: [{ productId: ids[0], qty: 2 }] });
  return final({
    ...(text.includes('[wantperson]') && { needsHuman: true }),
    ...(text.includes('[lowconf]') && { confidence: 0.3 }),
    reply: `eco:${tag}|${marker}|${names.join(',')}`,
    items: order ? [{ productId: ids[0], qty: 2 }] : [],
  });
}

// Slow model, only while a scenario arms it: milliseconds to wait before each answer.
let delayOf = () => 0;

const stub = http.createServer(async (req, res) => {
  try {
    const request = parse(await readBody(req));
    const record = { path: req.url, key: req.headers.authorization, request };
    modelCalls.push(record);
    const out = script(request);
    const wait = delayOf(request);
    if (wait) await sleep(wait);
    if (res.destroyed) return;
    if (out.status) {
      res.writeHead(out.status, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ error: { message: 'stand-in is down', code: out.status } }));
    }
    const message = { role: 'assistant', content: out.content ?? null, ...(out.tool_calls && { tool_calls: out.tool_calls }) };
    const base = { id: 'gen', model: 'stub/model', created: 0 };
    const usage = { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110, cost: 0.02 };
    const finish = out.tool_calls ? 'tool_calls' : 'stop';
    record.stream = request.stream === true;
    if (request.stream) {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const delta = { ...message, ...(out.tool_calls && { tool_calls: out.tool_calls.map((c, index) => ({ index, ...c })) }) };
      res.write(`data: ${JSON.stringify({ ...base, object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason: null }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ ...base, object: 'chat.completion.chunk', choices: [{ index: 0, delta: {}, finish_reason: finish }], usage })}\n\n`);
      return res.end('data: [DONE]\n\n');
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ...base, object: 'chat.completion', choices: [{ index: 0, message, finish_reason: finish }], usage }));
  } catch (error) {
    console.error('[stub]', error.message);
    res.writeHead(500);
    res.end();
  }
});

// ── Database reads ──────────────────────────────────────────────────────────────────────────
function sql(database, query) {
  return execFileSync('docker', ['exec', '-e', 'PGPASSWORD=t28-postgres', process.env.T28_PG, 'psql', '-h', '127.0.0.1',
    '-U', 'postgres', '-d', database, '-Atc', query], { encoding: 'utf8', timeout: 60000, maxBuffer: 64 * 1024 * 1024 }).trim();
}
const count = (database, query) => Number(sql(database, query));
const orders = (company) => count('t28', `SELECT count(*) FROM custom_object_records r JOIN object_definitions d ON d.id = r.object_id
  JOIN tenants t ON t.id = r.tenant_id WHERE d.api_name = 'Order' AND r.deleted_at IS NULL AND t.slug = '${company}'`);

// ── Company setup ───────────────────────────────────────────────────────────────────────────
const world = {};
async function setUp(company) {
  const login = ok(await api(company, 'POST', '/api/v1/auth/login', { email: 'admin@example.test', password: PASSWORD }), 'login');
  const token = login.accessToken;
  const record = async (object, data) =>
    ok(await api(company, 'POST', `/api/v1/objects/${object}/records`, { data }, token), `create ${object}`);
  const category = await record('Category', { Name: `Familia ${company}`, slug: `familia-${company}` });
  const product = await record('Product', {
    Name: `Producto ${company}`, slug: `producto-${company}`, familyId: category.id, status: 'activo',
    priceCents: company === 'acme' ? 1000 : 2000, currency: 'ARS', stock: 100000,
  });
  const botId = `bot-${company}`;
  const draft = ok(await api(company, 'POST', '/api/assistant-runtime-configs', {
    botId,
    templateMarkdown: `Sos la asesora. MARCA-${company}`,
    assistantConfig: {
      identity: { name: 'Vera', role: 'asesora de ventas' },
      communication: { language: 'es-AR', formality: 'casual', regionalStyle: 'rioplatense', verbosity: 'breve', technicalLevel: 'básico', emojiPolicy: 'sin emojis' },
      conversation: { askNamePolicy: 'never' },
      commercial: { primaryCta: 'Pedí tu cotización' },
    },
  }, token), 'draft');
  ok(await api(company, 'POST', `/api/assistant-runtime-configs/${draft.id}/publish`, undefined, token), 'publish');
  const assistant = async (userId) =>
    ok(await api(company, 'PUT', '/api/assistant-runtime-configs/chat-assistant', { userId, botId }, token), 'chat assistant');
  const userId = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()).sub;
  assert.ok(userId, 'no user id in the session');
  await assistant(userId);
  world[company] = { token, userId, product, configId: draft.id, botId, assistant };
}

// ── One turn ────────────────────────────────────────────────────────────────────────────────
let sequence = 0;
const replies = async (company, session) => {
  const page = ok(await api(company, 'GET', `/api/chat/messages?sessionId=${encodeURIComponent(session)}&limit=200`), 'messages');
  return page.messages.filter((m) => m.direction === 'outbound').map((m) => m.content);
};

/** Sends a visitor message and waits for the flow's answer to it (the first 2xx, or `wait`). */
async function turn(company, session, text, { expectStatus = 200, attempts = 1 } = {}) {
  const key = `m-${++sequence}`;
  const from = webhooks.length;
  ok(await api(company, 'POST', '/api/chat/send', { sessionId: session, chatInput: text }, undefined, { 'idempotency-key': key }), 'send');
  const mine = () => webhooks.slice(from).filter((w) => w.body?.wamids?.includes(key) && w.status !== 0);
  for (let i = 0; i < 3000; i += 1) {
    const found = mine();
    if (found.length >= attempts && (expectStatus !== 200 || found.at(-1).status === 200)) break;
    await sleep(100);
  }
  const found = mine();
  if (process.env.T28_DEBUG) {
    console.log('     [debug]', JSON.stringify({ webhooks: found.map((w) => [w.status, w.answer]),
      calls: calls.slice(-8).map((c) => [c.path, c.status, c.answer?.code]) }));
  }
  assert.ok(found.length >= attempts, `no webhook call for "${text}" (${found.length})`);
  const last = found.at(-1);
  if (expectStatus === 200) assert.equal(last.status, 200, `"${text}": ${JSON.stringify(found.map((w) => [w.status, w.answer]))}`);
  else assert.equal(last.status, expectStatus, `"${text}": ${JSON.stringify(last.answer)}`);
  return { ...last, key, all: found };
}
/** Waits until Vantegrate's job for the conversation is over. */
async function settled(company) {
  for (let i = 0; i < 2000; i += 1) {
    if (count('t28', `SELECT count(*) FROM jobs j JOIN tenants t ON t.id = j.tenant_id WHERE t.slug = '${company}' AND j.queue = 'chat.bot' AND j.state IN ('pending','running')`) === 0) return;
    await sleep(100);
  }
  throw new Error('chat jobs did not finish');
}
const conversationRow = (company, session) => {
  const [human, needsHuman, reason] = sql('t28', `SELECT c.is_human_in_the_loop, c.needs_human_intervention, coalesce(c.escalation_reason,'')
    FROM console_conversations c JOIN tenants t ON t.id = c.tenant_id WHERE t.slug = '${company}' AND c.session_key = '${session}'`).split('|');
  return { human: human === 't', needsHuman: needsHuman === 't', reason };
};
const conversationId = (company, session) =>
  sql('t28', `SELECT c.id FROM console_conversations c JOIN tenants t ON t.id = c.tenant_id WHERE t.slug = '${company}' AND c.session_key = '${session}'`);
const claims = (authorization) => JSON.parse(Buffer.from(authorization.split('.')[1], 'base64url').toString());
const clearHooks = () => { for (const list of Object.values(hooks)) list.length = 0; };

// ── Scenarios ───────────────────────────────────────────────────────────────────────────────
const results = [];
async function scenario(name, run) {
  if (process.env.T28_ONLY && !new RegExp(process.env.T28_ONLY).test(name)) return;
  const started = Date.now();
  try {
    await run();
    results.push([true, name]);
    console.log(`ok   ${name} (${((Date.now() - started) / 1000).toFixed(1)} s)`);
  } catch (error) {
    results.push([false, name]);
    console.log(`FAIL ${name}: ${error.message.slice(0, 900)}`);
  } finally {
    clearHooks();
  }
}

async function main() {
  await new Promise((r) => stub.listen(PORT('T28_STUB_PORT'), '127.0.0.1', r));
  await new Promise((r) => proxy.listen(PROXY, '127.0.0.1', r));
  for (const company of COMPANIES) await setUp(company);
  const tenantIds = Object.fromEntries(COMPANIES.map((c) => [c, sql('t28', `SELECT id FROM tenants WHERE slug = '${c}'`)]));

  await scenario('a request without the webhook key, or with another, is refused and runs nothing', async () => {
    const before = count('n8n', 'SELECT count(*) FROM execution_entity');
    for (const authorization of [undefined, 'Bearer wrong-key-000000000000000000']) {
      const res = await send(N8N, 'POST', '/webhook/vantegrate-chat-assistant',
        { 'content-type': 'application/json', ...(authorization && { authorization }) }, '{"userMsg":"hola"}');
      assert.ok([401, 403].includes(res.status), `HTTP ${res.status}`);
    }
    await sleep(500);
    assert.equal(count('n8n', 'SELECT count(*) FROM execution_entity'), before);
    assert.equal(calls.length, 0);
  });

  const talk = { acme: ['visitor-1', 'visitor-2'], globex: ['visitor-1', 'visitor-2'] };
  await scenario('two companies at once, same phone and same session ids, 20 turns each interleaved: nothing crosses', async () => {
    const start = { calls: calls.length, model: modelCalls.length };
    await Promise.all(COMPANIES.map(async (company) => {
      for (let i = 0; i < 20; i += 1) {
        const c = i % 2;
        const tag = `${company}-c${c}-${String(i).padStart(2, '0')}`;
        const text = i < 2 ? `me llamo Ana y mi teléfono es ${PHONE} [t:${tag}]` : `qué tienen [t:${tag}]`;
        const out = await turn(company, talk[company][c], text);
        assert.deepEqual(out.answer.replies, [`eco:${tag}|MARCA-${company}|Producto ${company}`], 'answer of its own turn, prompt and catalogue');
        assert.equal(out.body.apiUrl, `http://${company}.vg.test:${PROXY}`);
      }
    }));
    for (const company of COMPANIES) await settled(company);

    // Every call of the flow went to the company of its pass, about that pass's conversation.
    const owner = new Map(webhooks.map((w) => [w.body.conversationId, w.body.tenant]));
    for (const call of calls.slice(start.calls)) {
      if (!call.authorization) continue;
      const pass = claims(call.authorization);
      assert.equal(pass.t, tenantIds[call.company], `${call.path}: pass of another company`);
      assert.equal(owner.get(pass.c), call.company, `${call.path}: pass of another conversation`);
      assert.equal(call.status, 200, `${call.path}: ${JSON.stringify(call.answer)}`);
    }
    // Every model call carried only its own conversation: prompt, history and tool results.
    let histories = 0;
    for (const { request } of modelCalls.slice(start.model)) {
      const users = request.messages.filter((m) => m.role === 'user').map((m) => visitorText(m.content));
      const own = /\[t:([a-z]+)-c(\d)-/.exec(users.at(-1));
      const [, company, c] = own;
      const all = JSON.stringify(request.messages);
      const other = COMPANIES.find((x) => x !== company);
      assert.ok(!all.includes(`MARCA-${other}`) && !all.includes(`Producto ${other}`) && !all.includes(`Familia ${other}`), 'other company in the request');
      for (const u of users) assert.match(u, new RegExp(`\\[t:${company}-c${c}-`), 'history of another conversation');
      assert.ok(all.includes(`familia-${company}`), 'the categories of its company are in the instructions');
      assert.equal(request.max_tokens ?? request.max_completion_tokens, 4000);
      histories = Math.max(histories, users.length);
    }
    assert.ok(histories >= 10, `the memory was not used (${histories})`);
    // The memory is keyed by company and conversation.
    const keys = sql('memory', 'SELECT DISTINCT session_id FROM vantegrate_chat_memory ORDER BY 1').split('\n');
    const expected = COMPANIES.flatMap((c) => talk[c].map((s) => `${c}:${conversationId(c, s)}`)).sort();
    assert.deepEqual(keys, expected);
    // And Vantegrate stored in each chat only its own answers.
    for (const company of COMPANIES) {
      for (const [c, session] of talk[company].entries()) {
        const stored = await replies(company, session);
        assert.equal(stored.length, 10);
        for (const reply of stored) assert.match(reply, new RegExp(`^eco:${company}-c${c}-`));
      }
    }
  });

  const confirm = (company) => `confirmo, soy Ana, mi teléfono es ${PHONE} [t:${company}-order]`;

  await scenario('a confirmed order is created once, in its company, for that conversation', async () => {
    for (const company of COMPANIES) {
      const before = orders(company);
      const out = await turn(company, `buy-${company}`, confirm(company));
      assert.match(out.answer.replies[0], /^¡Listo! Tu pedido #\S+ fue creado\./);
      assert.equal(out.answer.needsHuman, undefined);
      assert.equal(orders(company), before + 1);
      const created = calls.filter((c) => c.path === '/api/v1/n8n/orders/from-agent' && c.company === company).at(-1);
      assert.equal(created.status, 201);
      assert.equal(created.body.channel, 'Web');
      assert.equal(created.body.items[0].productId, world[company].product.id);
    }
  });

  await scenario('Vantegrate retries the turn after the order was created: one order, same answer', async () => {
    const before = orders('acme');
    let lost = 0;
    hooks.afterWebhook.push(() => (lost++ === 0 ? 502 : undefined));
    const out = await turn('acme', 'retry-acme', confirm('acme'), { attempts: 2 });
    await settled('acme');
    assert.equal(orders('acme'), before + 1, 'the retry created another order');
    assert.equal(out.all[0].answer.replies[0], out.answer.replies[0]);
    assert.deepEqual(await replies('acme', 'retry-acme'), [out.answer.replies[0]]);
  });

  await scenario('409 ASSISTANT_CANNOT_ORDER: answers that a person will load the order, creates none', async () => {
    await world.acme.assistant(null);
    try {
      const before = orders('acme');
      const out = await turn('acme', 'cannot-acme', confirm('acme'));
      await settled('acme');
      assert.match(out.answer.replies[0], /todavía no está cargado.*una persona del equipo/);
      assert.equal(out.answer.needsHuman, undefined);
      assert.equal(orders('acme'), before);
      assert.equal(conversationRow('acme', 'cannot-acme').needsHuman, true);
      const sent = await replies('acme', 'cannot-acme');
      assert.ok(sent.includes(out.answer.replies[0]), `the customer did not get the answer: ${sent}`);
    } finally {
      await world.acme.assistant(world.acme.userId);
    }
  });

  await scenario('409 CONVERSATION_HAS_CUSTOMER: asks for a person, creates no second order', async () => {
    await turn('globex', 'two-phones', confirm('globex'));
    await settled('globex');
    const before = orders('globex');
    const out = await turn('globex', 'two-phones', 'confirmo, mi teléfono es 1144443333 [t:globex-other]');
    await settled('globex');
    assert.equal(out.answer.needsHuman, true);
    assert.equal(out.answer.needsHumanReason, 'La conversación ya tiene un cliente con otro teléfono');
    assert.equal(orders('globex'), before);
    assert.equal(conversationRow('globex', 'two-phones').needsHuman, true);
  });

  const during = (pathPattern, action) => {
    let ran = false;
    hooks.beforeApi.push(async (call) => {
      if (!ran && pathPattern.test(call.path)) { ran = true; await action(call); }
    });
  };

  await scenario('409 CONTACT_BLOCKED while ordering: ends without answering, nothing created', async () => {
    const before = orders('acme');
    during(/customers\/from-agent/, async () => {
      ok(await api('acme', 'POST', `/api/chat/conversations/${conversationId('acme', 'blocked-acme')}/block`, {}, world.acme.token), 'block');
    });
    const out = await turn('acme', 'blocked-acme', confirm('acme'));
    assert.deepEqual(out.answer, { replies: [] });
    assert.equal(calls.at(-1).answer.code, 'CONTACT_BLOCKED');
    assert.equal(orders('acme'), before);
    await settled('acme');
    assert.deepEqual(await replies('acme', 'blocked-acme'), []);
  });

  for (const [name, path, session] of [
    ['before the model is asked', /agent\/llm/, 'taken-model'],
    ['before the order is loaded', /customers\/from-agent/, 'taken-order'],
  ]) {
    await scenario(`409 CONVERSATION_NOT_WITH_ASSISTANT ${name}: ends without answering`, async () => {
      const before = orders('acme');
      during(path, async () => {
        ok(await api('acme', 'PUT', `/api/chat/conversations/${conversationId('acme', session)}/human-in-the-loop`,
          { isHumanInTheLoop: true }, world.acme.token), 'take over');
      });
      const out = await turn('acme', session, confirm('acme'));
      assert.deepEqual(out.answer, { replies: [] });
      assert.equal(orders('acme'), before);
      await settled('acme');
      assert.deepEqual(await replies('acme', session), []);
    });
  }

  await scenario('429 of the Sellium cap: an error status, and Vantegrate hands the chat to a person', async () => {
    during(/agent\/llm/, async () => {
      ok(await api('globex', 'PUT', '/api/v1/admin/ai-usage/caps/sellium', { capCents: 1, warnAtPercent: 80, onLimit: 'pause' }, world.globex.token), 'cap');
    });
    try {
      const out = await turn('globex', 'capped', 'qué tienen [t:globex-capped]', { expectStatus: 503 });
      assert.ok(calls.some((c) => c.answer?.code === 'AI_APP_CAP_REACHED'), 'the gateway did not refuse');
      assert.equal(out.answer.error, 'assistant_unavailable');
      await settled('globex');
      assert.equal(conversationRow('globex', 'capped').needsHuman, true);
      assert.ok((await replies('globex', 'capped')).every((r) => !r.startsWith('eco:')));
    } finally {
      ok(await api('globex', 'DELETE', '/api/v1/admin/ai-usage/caps/sellium', undefined, world.globex.token), 'uncap');
    }
  });

  await scenario('429 TURN_CALL_LIMIT: asks for a person instead of repeating the loop', async () => {
    hooks.faultApi.push((call) => (/agent\/llm/.test(call.path)
      ? { status: 429, body: { type: 'about:blank', status: 429, code: 'TURN_CALL_LIMIT', detail: 'Se llegó al máximo de llamadas al modelo para este mensaje.' } }
      : null));
    const out = await turn('acme', 'loop', 'qué tienen [t:acme-loop]');
    assert.equal(out.answer.needsHuman, true);
    assert.match(out.answer.needsHumanReason, /máximo de llamadas/);
  });

  await scenario('provider down: 503, retried by Vantegrate, then a person takes the chat', async () => {
    const out = await turn('acme', 'down', 'qué tienen [down] [t:acme-down]', { expectStatus: 503, attempts: 5 });
    assert.ok(out.all.every((w) => w.status === 503), JSON.stringify(out.all.map((w) => w.status)));
    await settled('acme');
    assert.equal(conversationRow('acme', 'down').needsHuman, true);
  });

  await scenario('an answer of the model that fails validation: today\'s hand-over text', async () => {
    const out = await turn('acme', 'badjson', 'hola [badjson] [t:acme-bad]');
    assert.deepEqual(out.answer.replies, ['Te derivo con un humano. Esperá un momento, alguien se va a comunicar con vos.']);
    assert.equal(out.answer.needsHumanReason, 'La respuesta automática no superó la validación');
  });

  await scenario('botId null: today\'s text that the assistant cannot start, and a person', async () => {
    ok(await api('globex', 'POST', `/api/assistant-runtime-configs/${world.globex.configId}/archive`, undefined, world.globex.token), 'archive');
    const before = modelCalls.length;
    const out = await turn('globex', 'no-bot', 'hola [t:globex-nobot]');
    assert.equal(out.body.botId, null);
    assert.deepEqual(out.answer.replies, ['Ahora mismo no puedo iniciar el asistente. ¿Podés intentar de nuevo en un momento?']);
    assert.equal(out.answer.needsHuman, true);
    assert.equal(modelCalls.length, before);
  });

  await scenario('«Probar en el flujo real»: answers, writes nothing and does not touch a real chat\'s memory', async () => {
    const memory = () => sql('memory', "SELECT coalesce(string_agg(id::text, ',' ORDER BY id), '') FROM vantegrate_chat_memory WHERE session_id NOT LIKE 'test:%'");
    const state = () => [memory(), orders('acme'), count('t28', 'SELECT count(*) FROM console_conversations'), count('t28', 'SELECT count(*) FROM custom_object_records')];
    const before = state();
    const from = calls.length;
    for (const message of ['qué tienen [t:acme-test]', confirm('acme')]) {
      const res = ok(await api('acme', 'POST', `/api/assistant-runtime-configs/${world.acme.configId}/chat-test-real`,
        { session: {}, message }, world.acme.token), 'test real');
      if (message.startsWith('confirmo')) assert.match(res.responseText, /en una prueba no se crea nada/);
      else assert.equal(res.responseText, 'eco:acme-test|MARCA-acme|Producto acme');
    }
    assert.deepEqual(state(), before);
    const made = calls.slice(from);
    assert.ok(made.every((c) => c.status === 200), JSON.stringify(made.map((c) => [c.path, c.status])));
    assert.ok(!made.some((c) => /from-agent|display-name|needs-human/.test(c.path)));
    assert.ok(count('memory', "SELECT count(*) FROM vantegrate_chat_memory WHERE session_id LIKE 'test:acme:%'") > 0);
  });

  await scenario('a failing price preview does not break the turn: the model is told', async () => {
    const out = await turn('acme', 'bad-preview', 'qué precio tiene [badpreview] [t:acme-preview]');
    assert.match(out.answer.replies[0], /^preview:.*validation-error/);
  });

  await scenario('the model chooses what to search, and nothing else of the request', async () => {
    const from = calls.length;
    const out = await turn('acme', 'search', 'qué tienen [search] [nocatalog] [t:acme-search]');
    assert.match(out.answer.replies[0], /^catalog:\{"ok":true,.*Producto acme/);
    const asked = calls.slice(from).find((c) => c.path.startsWith('/api/products'));
    assert.deepEqual([asked.company, asked.path, asked.authorization],
      ['acme', '/api/products?pageSize=12&search=Producto&category=familia-acme', undefined]);
  });

  await scenario('a catalogue that fails: the model is told, not left with nothing', async () => {
    hooks.faultApi.push((call) => (/^\/api\/products/.test(call.path)
      ? { status: 500, body: { status: 500, code: 'INTERNAL_ERROR' } }
      : null));
    const out = await turn('acme', 'no-catalog', 'qué tienen [nocatalog] [t:acme-nocat]');
    assert.match(out.answer.replies[0], /^catalog:.*catalogo_no_disponible/);
  });

  await scenario('a retry that arrives while the order is being created: no second order, a person checks', async () => {
    const before = orders('acme');
    during(/customers\/from-agent/, async () => {
      const w = webhooks.at(-1).body;
      const key = createHash('md5').update(`acme:${w.conversationId}:${w.wamids[0]}`).digest('hex');
      sql('memory', `INSERT INTO vantegrate_turn_orders (turn_key) VALUES ('${key}')`);
    });
    const out = await turn('acme', 'in-flight', confirm('acme'));
    assert.equal(out.answer.needsHuman, true);
    assert.match(out.answer.replies[0], /Te derivo con un humano/);
    assert.equal(orders('acme'), before);
    assert.equal(sql('memory', "SELECT count(*) FROM vantegrate_turn_orders WHERE turn_key !~ '^[0-9a-f]{32}$'"), '0', 'the claim table holds only hashes');
  });

  // Meta's webhook needs a whole integration, so this turn is posted as Vantegrate would post it,
  // with a pass signed with the test server's secret.
  await scenario('WhatsApp: the phone is the conversation\'s number, whatever the visitor writes', async () => {
    const id = randomUUID();
    const waId = '5491155551234';
    sql('t28', `INSERT INTO console_conversations (id, tenant_id, channel, session_key) VALUES ('${id}', '${tenantIds.acme}', 'Whatsapp', '${waId}')`);
    const b64 = (value) => Buffer.from(value).toString('base64url');
    const head = `vtp1.${b64(JSON.stringify({ t: tenantIds.acme, c: id, j: randomUUID(), e: Math.floor(Date.now() / 1000) + 600 }))}`;
    const key = createHmac('sha256', process.env.T28_SECRET).update('vantegrate.agent-turn-pass.v1').digest();
    const turnPass = `${head}.${createHmac('sha256', key).update(head).digest('base64url')}`;
    const before = orders('acme');
    const from = calls.length;
    const res = await send(N8N, 'POST', '/webhook/vantegrate-chat-assistant',
      { 'content-type': 'application/json', authorization: `Bearer ${TOKEN}` },
      JSON.stringify({
        waId, displayName: 'Ana', wamids: ['wamid.t28'], userMsg: `confirmo, anotá el 1144440000 [t:acme-wa]`, adjuntos: [],
        channel: 'Whatsapp', conversationId: id, tenant: 'acme', entorno: 'prod', botId: world.acme.botId, turnPass,
        apiUrl: `http://acme.vg.test:${PROXY}`,
      }));
    assert.equal(res.status, 200, String(res.raw));
    assert.match(res.body.replies[0], /^¡Listo! Tu pedido #\S+ fue creado\./);
    assert.equal(orders('acme'), before + 1);
    assert.equal(calls.slice(from).find((c) => c.path === '/api/customers/from-agent').body.phone, waId);
  });

  // The shipped node, not the copy the test adapts for itself: only https, only under the base domain.
  await scenario('the shipped flow accepts only https hosts under the one allowed base domain', async () => {
    const shipped = JSON.parse(readFileSync(process.env.T28_FLOW, 'utf8'));
    const code = shipped.nodes.find((n) => n.name === '00 · Mapear turno').parameters.jsCode;
    const run = (source, apiUrl) => new Function('$json', source)({ body: {
      apiUrl, tenant: 'acme', conversationId: 'c', turnPass: 'p', userMsg: 'hola', waId: 's', channel: 'Web',
    } }).json;
    assert.throws(() => run(code, 'https://acme.example.test'), /Falta configurar ALLOWED_BASE_DOMAIN/, 'while it is the placeholder, everything is refused');
    const placeholder = "const ALLOWED_BASE_DOMAIN = 'REPLACE-WITH-YOUR-BASE-DOMAIN';";
    assert.ok(code.includes(placeholder), 'the constant the installer writes');
    const installed = code.replace(placeholder, "const ALLOWED_BASE_DOMAIN = 'base.test';");
    for (const good of ['https://acme.base.test', 'https://acme.base.test/', 'https://ACME-2.Base.Test']) {
      assert.equal(run(installed, good).apiUrl, good.replace(/\/$/, ''));
    }
    for (const bad of [
      'http://acme.base.test', 'https://base.test', 'https://evil-base.test', 'https://acme.evil-base.test',
      'https://base.test.evil.com', 'https://acme.base.test.evil.com', 'https://acme.baseXtest',
      'https://acme.base.test@evil.com', 'https://evil.com@acme.base.test', 'https://acme.base.test:444',
      'https://acme.base.test:443', 'https://evil.com\\.base.test', 'https://acme.base.test\\@evil.com',
      'https://evil.com/.base.test', 'https://evil.com?.base.test', 'https://evil.com#.base.test',
      'https://acme.base.test/api', 'https://a.b.base.test', 'https://.base.test', 'https://acme.base.test.',
      'https://acme%2ebase.test', 'https://acme.base.test\nhttps://evil.com', 'ftp://acme.base.test', '',
    ]) {
      assert.throws(() => run(installed, bad), /apiUrl/, `accepted ${JSON.stringify(bad)}`);
    }
  });

  await scenario('an address outside the base domain is refused with an error status and nothing is called', async () => {
    const from = [calls.length, modelCalls.length];
    for (const apiUrl of [`http://acme.vg.test.evil.test:${PROXY}`, `http://evil-vg.test:${PROXY}`]) {
      const res = await send(N8N, 'POST', '/webhook/vantegrate-chat-assistant',
        { 'content-type': 'application/json', authorization: `Bearer ${TOKEN}` },
        JSON.stringify({ apiUrl, tenant: 'acme', conversationId: randomUUID(), turnPass: 'vtp1.x.y', userMsg: 'hola', waId: 'x', channel: 'Web', botId: 'bot-acme' }));
      assert.equal(res.status, 500, `${apiUrl}: ${res.status} ${res.raw}`);
    }
    assert.deepEqual([calls.length, modelCalls.length], from);
  });

  for (const [mark, why, reason] of [
    ['[wantperson]', 'the model also asked for a person', 'Revisión requerida'],
    ['[lowconf]', 'the model was not confident', 'Baja confianza de clasificación'],
  ]) {
    await scenario(`a confirmed order when ${why}: the order, a person, and the customer reads both`, async () => {
      const before = orders('acme');
      const session = `both-${mark.slice(1, -1)}`;
      // The second case also loses the first answer: the retry must keep asking for the person.
      let lost = mark === '[lowconf]' ? 0 : 1;
      hooks.afterWebhook.push(() => (lost++ === 0 ? 502 : undefined));
      const out = await turn('acme', session, `${confirm('acme')} ${mark}`, { attempts: mark === '[lowconf]' ? 2 : 1 });
      await settled('acme');
      assert.equal(orders('acme'), before + 1);
      assert.equal(out.answer.needsHuman, true);
      assert.equal(out.answer.needsHumanReason, reason);
      assert.match(out.answer.replies[0], /^¡Listo! Tu pedido #\S+ fue creado\..*una persona del equipo te va a escribir/s);
      assert.equal(conversationRow('acme', session).needsHuman, true);
      assert.deepEqual(await replies('acme', session), [out.answer.replies[0]]);
    });
  }

  await scenario('an agent that never stops calling tools: a person takes it, within the 15 calls of a message', async () => {
    const from = modelCalls.length;
    const out = await turn('acme', 'forever', 'qué tienen [forever] [t:acme-forever]');
    await settled('acme');
    assert.deepEqual(out.answer.replies, ['Te derivo con un humano. Esperá un momento, alguien se va a comunicar con vos.']);
    assert.equal(out.answer.needsHuman, true);
    const used = modelCalls.length - from;
    assert.ok(used >= 2 && used <= 14, `${used} model calls: one of the 15 is kept to ask why the model failed`);
    assert.ok((await replies('acme', 'forever')).every((r) => !/agent stopped/i.test(r)));
  });

  // Vantegrate waits N8N_TIMEOUT_MS (120 s here, the value the install steps ask for).
  for (const [name, session, slow] of [
    ['one model call that hangs', 'hung', () => 130000],
    ['many slow model calls', 'slow', () => 40000],
  ]) {
    await scenario(`${name}: the flow gives up before Vantegrate does, and the retry answers once`, async () => {
      const tag = `acme-${session}`;
      let seen = 0;
      let first = true;
      delayOf = (request) => (first && JSON.stringify(request.messages).includes(`[t:${tag}]`) ? slow(seen++) : 0);
      hooks.afterWebhook.push(() => { first = false; });
      try {
        const text = `qué tienen ${session === 'slow' ? '[slowtools] ' : ''}[t:${tag}]`;
        const out = await turn('acme', session, text, { attempts: 2 });
        const [one, two] = out.all;
        const took = (one.done - one.at) / 1000;
        console.log(`     first attempt answered ${one.status} after ${took.toFixed(0)} s`);
        assert.ok(took < 118, `the flow took ${took} s`);
        assert.ok(one.status >= 500, `HTTP ${one.status}`);
        assert.equal(two.status, 200);
        assert.ok(two.at >= one.done, 'the retry overlapped the first attempt');
        await settled('acme');
        assert.equal((await replies('acme', session)).length, 1);
        // What was given up on stops asking the model: nothing more is spent for that turn.
        if (session === 'slow') {
          await sleep(45000);
          const turnOf = (authorization) => claims(authorization).j;
          const late = calls.filter((c) => /agent\/llm/.test(c.path) && c.at > one.done && turnOf(c.authorization) === claims(`Bearer ${one.body.turnPass}`).j);
          assert.equal(late.length, 0, `${late.length} model calls after the flow gave up`);
        }
      } finally {
        delayOf = () => 0;
      }
    });
  }

  await scenario('a second run finds the ports busy and leaves this run\'s containers alone', async () => {
    const script = fileURLToPath(new URL('./chat-assistant-test.sh', import.meta.url));
    const second = spawnSync('bash', [script], { encoding: 'utf8', timeout: 120000 });
    assert.notEqual(second.status, 0);
    assert.match(second.stderr, /port \d+ is busy/);
    for (const name of [process.env.T28_PG, process.env.T28_N8N]) {
      const state = spawnSync('docker', ['inspect', '-f', '{{.State.Running}}', name], { encoding: 'utf8', timeout: 60000 });
      assert.equal(state.stdout.trim(), 'true', `${name} was removed by the second run`);
    }
  });

  await scenario('no execution is kept, nothing secret reaches the n8n log, and what was marked gets erased', async () => {
    const passes = webhooks.map((w) => w.body?.turnPass).filter(Boolean);
    assert.ok(passes.length > 40);
    const kept = sql('n8n', `SELECT coalesce(string_agg(d.data, ' '), '') FROM execution_data d`);
    const listed = count('n8n', 'SELECT count(*) FROM execution_entity WHERE "deletedAt" IS NULL');
    const marked = count('n8n', 'SELECT count(*) FROM execution_entity WHERE "deletedAt" IS NOT NULL');
    const log = execFileSync('sh', ['-c', `docker logs ${process.env.T28_N8N} 2>&1`], { encoding: 'utf8', timeout: 60000, maxBuffer: 64 * 1024 * 1024 });
    const left = passes.filter((p) => kept.includes(p)).length;
    // n8n does not erase at once what it was told not to keep: it marks the row deleted and
    // erases it on a later pruning round (ops/n8n/README.md says how long).
    console.log(`     executions listed: ${listed}; marked deleted and not yet erased: ${marked}, holding ${left} passes`);
    assert.equal(listed, 0, 'executions are kept');
    assert.equal(passes.filter((p) => log.includes(p)).length, 0, 'a turnPass is in the log');
    assert.ok(!log.includes(TOKEN), 'the webhook key is in the log');
    // The Webhook node's output carries the request headers: the key shares the fate of the pass.
    console.log(`     webhook key also in that data: ${kept.includes(TOKEN)}`);
    // The test runs n8n with no grace period and a pruning round each minute.
    let remaining = marked;
    for (let i = 0; i < 180 && remaining > 0; i += 1) {
      await sleep(1000);
      remaining = count('n8n', 'SELECT count(*) FROM execution_entity');
    }
    assert.equal(remaining, 0, 'marked executions were not erased');
    assert.equal(count('n8n', 'SELECT count(*) FROM execution_data'), 0);
  });

  const failed = results.filter(([passed]) => !passed).length;
  console.log(`\n${results.length - failed} passed, ${failed} failed; ${webhooks.length} webhook calls, ${calls.length} API calls, ${modelCalls.length} model calls`);
  console.log(`model requests: stream=${[...new Set(modelCalls.map((c) => c.stream))]}, path=${[...new Set(modelCalls.map((c) => c.path))]}`);
  process.exitCode = failed ? 1 : 0;
  stub.close();
  proxy.close();
  stub.closeAllConnections();
  proxy.closeAllConnections();
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
