// node --test scripts/setup-ui/check-rules.test.mjs
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import http from 'node:http';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { appColorTokens, chromium, measureScreen, RULES, VIEWPORTS } from './measure.mjs';

const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), 'check-rules.mjs');
const [DESKTOP, , PHONE] = VIEWPORTS;
const TOKENS = ['#FFFFFF', '#F7F5F1', '#1F2937', '#0B1058', '#E2E8F0', 'var(--color-muted)'];

const STYLE = `
  :root { --color-muted: #5C6470 }
  * { margin: 0; padding: 0; box-sizing: border-box; font: inherit; color: inherit }
  body { font: 400 14px/20px Arial, sans-serif; color: #1F2937; background: #F7F5F1 }
  main { padding: 24px }
  h1 { font: 700 24px/32px Arial } h2 { font: 600 20px/28px Arial }
  section, .block { display: block; margin-top: 16px }
  [data-setup-box] { background: #FFFFFF; border: 1px solid #E2E8F0; padding: 20px }
  [data-setup-panel] { background: #0B1058; color: #FFFFFF; padding: 28px }
  [data-setup-row] { display: grid; grid-template-columns: 1fr 1fr; gap: 16px }
  @media (max-width: 500px) {
    main { padding: 16px }
    [data-setup-box] { padding: 16px } [data-setup-panel] { padding: 20px }
    [data-setup-row] { grid-template-columns: 1fr }
  }
  button, input[type=text] { min-height: 44px; min-width: 44px; background: #FFFFFF; border: 1px solid #E2E8F0; padding: 8px 12px }
  [role=switch] span { display: block; width: 36px; height: 20px; background: #0B1058 }
  .radio { display: flex; align-items: center; gap: 8px; min-height: 44px }
  .radio input { width: 24px; height: 24px }
`;

const GOOD = `
  <h1>Modelo de IA</h1>
  <section data-setup-panel="navy"><p>Modelo en uso</p></section>
  <section data-setup-box>
    <h2>Opciones</h2>
    <label class="block" for="name">Nombre</label>
    <input type="text" id="name" placeholder="Nombre">
    <ul><li><button type="button" role="switch" aria-checked="true" aria-label="Avisos"><span></span></button></li></ul>
    <label class="radio"><input type="radio" name="m" checked> El general</label>
    <div data-overflow-left="false"><table><tbody><tr><td>Sellium</td></tr></tbody></table></div>
  </section>
  <h2 class="block">Más</h2>
  <div data-setup-row class="block">
    <div data-setup-box><p>Uno</p></div>
    <div data-setup-box><p>Dos</p></div>
  </div>`;

const MODAL = (attributes, body) => `
  <div role="dialog" aria-labelledby="mt" ${attributes} style="position:fixed;inset:0;display:flex;align-items:center;justify-content:center">
    <div style="background:#FFFFFF;width:320px;padding:20px"><h2 id="mt">Nueva casilla</h2>${body}</div>
  </div>`;
const CLOSE = '<button type="button" aria-label="Cerrar">x</button>';

const add = (html) => GOOD + html;
/** One broken page per rule: [rule, body, viewport]. */
const BROKEN = [
  ['letra', add('<p style="font-size:13px">Texto</p>')],
  ['interlineado', add('<p style="line-height:24px">Texto</p>')],
  ['grosor', add('<p style="font-weight:500">Texto</p>')],
  ['largo de renglón', add(`<p>${'palabra '.repeat(11)}</p>`)],
  ['contraste', add('<p style="color:#E2E8F0">Texto</p>')],
  ['área de toque', add('<button type="button" style="min-height:0;height:20px;padding:0">Ir</button>')],
  ['área de toque', add('<button type="button" style="min-height:36px;height:36px">Ir</button>'), PHONE],
  ['espacios de 4', add('<p style="padding-top:6px">Texto</p>')],
  ['un solo título', add('<h1>Otro</h1>')],
  ['orden de títulos', add('<h4>Salto</h4>')],
  ['un bloque azul', add('<section data-setup-panel="navy"><p>Otro</p></section>')],
  ['nada fuera de la pantalla', add('<button type="button" style="position:absolute;left:1420px">Fuera</button>')],
  ['sin desborde', add('<div style="width:2000px;height:4px"></div>')],
  ['palabra entera', add('<p style="width:40px;overflow-wrap:anywhere">Configuración</p>')],
  ['texto de ayuda entero', add('<input type="text" aria-label="b" style="width:60px" placeholder="Buscar por nombre o correo">')],
  ['tabla por defecto', add('<table><tbody><tr><td>Suelta</td></tr></tbody></table>')],
  ['cajas marcadas', '<h1>Sin cajas</h1><p>Texto</p>'],
  ['margen interno', add('<section data-setup-box style="padding:12px"><p>Texto</p></section>')],
  ['margen interno', GOOD.replace('data-setup-panel="navy"', 'data-setup-panel="navy" style="padding:20px"')],
  ['títulos alineados', add('<h2 style="margin-left:12px">Corrido</h2>')],
  ['interruptor visible', add('<div><button type="button" role="switch" aria-checked="false" aria-label="Vacío" style="background:none;border:0"></button></div>')],
  ['opción visible', add('<label class="radio"><input type="radio" style="opacity:0"> Uno propio</label>')],
  ['color de la paleta', add('<p style="background:#FFEEDD">Texto</p>')],
  ['filas parejas', add('<div data-setup-row class="block" style="align-items:start"><div data-setup-box><p>a</p></div><div data-setup-box><p>b</p><p>c</p></div></div>')],
  ['ventana con título', GOOD + `<div role="dialog" aria-describedby="d" style="position:fixed;inset:0;background:#FFFFFF"><p id="d">Sin título</p>${CLOSE}</div>`],
  ['ventana con descripción', add(MODAL('', CLOSE))],
  ['ventana con cierre', add(MODAL('aria-describedby="d"', '<p id="d">Qué hace</p>'))],
  ['ventana entera en pantalla', add(MODAL('aria-describedby="d"', `<p id="d">Qué hace</p>${CLOSE}<div style="height:1200px"></div>`))],
  [
    'ventana entera en pantalla',
    add(MODAL('aria-describedby="d"', `<p id="d">Qué hace</p>${CLOSE}<div style="height:200px;overflow:auto"><input type="text" aria-label="a"><div style="height:600px"></div></div>`)),
    PHONE,
  ],
];

let browser;
before(async () => {
  browser = await chromium.launch();
});
after(() => browser.close());

async function measure(body, viewport, tokens = TOKENS) {
  const page = await browser.newPage({ viewport });
  try {
    await page.setContent(`<!doctype html><style>${STYLE}</style><main>${body}</main>`);
    return await measureScreen(page, { tokens });
  } finally {
    await page.close();
  }
}

describe('measureScreen', () => {
  for (const viewport of VIEWPORTS) {
    test(`a page that follows the rules passes at ${viewport.width}`, async () => {
      const { violations, texts, marked } = await measure(GOOD, viewport);
      assert.deepEqual(violations, []);
      assert.deepEqual(marked, { boxes: 3, panels: 1, rows: 1 });
      assert.ok(texts > 5);
    });
  }

  test('a correct window passes', async () => {
    const { violations } = await measure(add(MODAL('aria-describedby="d"', `<p id="d">Qué hace</p>${CLOSE}`)), DESKTOP);
    assert.deepEqual(violations, []);
  });

  test('visually hidden text, the app menu and the Setup side menu are not measured', async () => {
    const hidden = '<span style="position:absolute;width:1px;height:1px;overflow:hidden;font-size:9px">Solo lector</span>';
    const menu = '<aside><p style="font-size:11px">Menú</p></aside>';
    const { violations } = await measure(`<div data-tone="neutral">${menu}<div>${add(hidden)}</div></div>`, DESKTOP);
    assert.deepEqual(violations, []);
  });

  test('every rule has a violating page', () => {
    assert.deepEqual(RULES.filter((rule) => !BROKEN.some(([r]) => r === rule)), []);
  });

  for (const [rule, body, viewport = DESKTOP] of BROKEN) {
    test(`detects «${rule}» at ${viewport.width}`, async () => {
      const { violations } = await measure(body, viewport);
      assert.ok(violations.some((v) => v.rule === rule), `got ${JSON.stringify(violations)}`);
    });
  }

  test('the palette is read from the app tokens', async () => {
    const tokens = appColorTokens();
    assert.ok(tokens.includes('#F7F5F1') && tokens.includes('var(--color-surface)'));
    const { violations } = await measure(add('<p style="background:#FB2C36;color:#FFFFFF">Rojo de Tailwind</p>'), DESKTOP, tokens);
    assert.ok(violations.some((v) => v.rule === 'color de la paleta' && v.what.startsWith('#FB2C36')));
  });
});

/** A stand-in for the app: a login that posts, and one page that tries to write when it opens. */
function fakeApp(body) {
  const writes = [];
  const server = http.createServer((req, res) => {
    if (req.method !== 'GET') writes.push(req.url);
    if (req.url.startsWith('/api/auth/login')) {
      res.statusCode = req.url.endsWith('?ok') ? 200 : 401;
      return res.end('{}');
    }
    if (req.url === '/api/usage') {
      res.setHeader('content-type', 'application/json');
      return res.end(JSON.stringify({ monthStart: '2026-12-01', today: '2026-12-22', budgetCents: 5000, monthToDateMicroUsd: 0 }));
    }
    res.setHeader('content-type', 'text/html; charset=utf-8');
    if (req.url === '/login') {
      return res.end(`<!doctype html><label>Correo electrónico <input id="e"></label><label>Contraseña <input id="p" type="password"></label>
        <button onclick="fetch('/api/auth/login?' + p.value, {method:'POST'}).then((r) => r.ok && (location = '/app'))">Iniciar sesión</button>`);
    }
    res.end(`<!doctype html><style>${STYLE}</style><main>${body}</main><script>fetch('/api/save', {method:'PUT'}).catch(() => {})</script>`);
  });
  return new Promise((resolve) => server.listen(0, () => resolve({ server, writes, url: `http://localhost:${server.address().port}` })));
}

const cli = (env, args = []) =>
  new Promise((resolve) => {
    execFile('node', [CLI, ...args], { env: { ...process.env, ...env } }, (error, stdout, stderr) =>
      resolve({ code: error?.code ?? 0, stdout, stderr }),
    );
  });

describe('command line', () => {
  const route = '/setup/administracion/vantios-consumo';
  // Small text that is only drawn once there is spend.
  const SPEND = `<script>fetch('/api/usage').then((r) => r.json()).then((u) => {
    if (u.monthToDateMicroUsd) document.querySelector('main').insertAdjacentHTML('beforeend', '<p style="font-size:13px">Gasto</p>');
  })</script>`;

  test('refuses a host that is not local', async () => {
    for (const url of ['https://bravik.example.com', 'http://localhost.example.com', 'http://127.0.0.1:3000']) {
      const { code, stderr } = await cli({ SETUP_CHECK_URL: url });
      assert.equal(code, 2);
      assert.match(stderr, /solo corre contra localhost/);
    }
  });

  test('refuses an unknown route', async () => {
    const { code, stderr } = await cli({}, ['/setup/nada']);
    assert.equal(code, 2);
    assert.match(stderr, /ruta desconocida/);
  });

  test('exits 2 when the app is down', async () => {
    const { server, url } = await fakeApp('');
    server.close();
    const { code, stderr } = await cli({ SETUP_CHECK_URL: url });
    assert.equal(code, 2);
    assert.match(stderr, /la app no responde/);
  });

  test('exits 2 when the login fails', { timeout: 200_000 }, async () => {
    const { server, url } = await fakeApp(GOOD);
    const { code, stderr } = await cli({ SETUP_CHECK_URL: url, SETUP_CHECK_PASSWORD: 'mala' }, [route]);
    server.close();
    assert.equal(code, 2);
    assert.match(stderr, /no se pudo iniciar sesión/);
  });

  for (const [title, body, expected, line] of [
    ['exits 0 when every rule holds, without writing', GOOD, 0, 'Todas las reglas se cumplen'],
    ['exits 1 and names the rule, the size and the element', add('<p style="font-size:13px">Chico</p>'), 1, `390 ${route}: 13px <p> «Chico»`],
    ['measures the screen with sample data too', GOOD + SPEND, 1, `390 ${route} (con gasto): 13px <p> «Gasto»`],
  ]) {
    test(title, async () => {
      const { server, writes, url } = await fakeApp(body);
      const { code, stdout } = await cli({ SETUP_CHECK_URL: url, SETUP_CHECK_PASSWORD: 'ok' }, [route]);
      server.close();
      assert.equal(code, expected, stdout);
      assert.ok(stdout.includes(line), stdout);
      assert.match(stdout, /6 pantallas medidas/);
      assert.match(stdout, /bloqueados: PUT \/api\/save/);
      assert.deepEqual(writes, ['/api/auth/login?ok']);
    });
  }
});
