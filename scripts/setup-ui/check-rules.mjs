// Checks the Setup screens of a running app against design/setup-combinado/reglas.md. Read-only.
// Usage: node scripts/setup-ui/check-rules.mjs [--screenshots <dir>] [route ...]
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { appColorTokens, chromium, measureScreen, RULES, VIEWPORTS } from './measure.mjs';
import { STATES } from './states.mjs';

/** Screens under check. A PR that moves a Setup screen to the new look adds its route here. */
export const ROUTES = [
  '/setup',
  '/setup/resumen',
  '/setup/aplicaciones',
  '/setup/aplicaciones/consumo',
  '/setup/laboratorio/agentes',
  '/setup/laboratorio/agentes?agente=arconte-reading',
  '/setup/laboratorio/ajustes',
  '/setup/sellium/consumo',
  '/setup/arconte/consumo',
  '/setup/sellium/modelo-ia',
  '/setup/arconte/modelo-ia',
  '/setup/administracion/vantios-consumo',
  '/setup/sellium/resumen',
  '/setup/administracion/carpetas',
  '/setup/agentes/general',
  '/setup/arconte/resumen',
  '/setup/arconte/canales',
  '/setup/arconte/lectura',
  '/setup/arconte/alertas',
  '/setup/administracion/vantios-resumen',
  '/setup/administracion/vantios',
  '/setup/administracion/vantios-modelo',
  '/setup/administracion/vantios-instrucciones',
  '/setup/administracion/vantios-conversaciones',
  '/setup/administracion/users',
  '/setup/administracion/empresa',
  '/setup/administracion/navegacion',
  '/setup/administracion/permission-sets',
  '/setup/administracion/permission-set-groups',
  '/setup/administracion/correo',
  '/setup/administracion/credenciales-externas',
  '/account',
];

const EXAMPLES = 8;

function stop(message) {
  console.error(`check-rules: ${message}`);
  process.exit(2);
}

let args;
try {
  args = parseArgs({ allowPositionals: true, options: { screenshots: { type: 'string' } } });
} catch (error) {
  stop(error.message);
}
const routes = args.positionals.length ? args.positionals : ROUTES;
for (const route of routes) if (!ROUTES.includes(route)) stop(`ruta desconocida ${route}. Rutas: ${ROUTES.join(' ')}`);

let base;
try {
  base = new URL(process.env.SETUP_CHECK_URL || 'http://bravik.localhost:3000');
} catch {
  stop('SETUP_CHECK_URL no es una URL');
}
if (!['http:', 'https:'].includes(base.protocol) || !(base.hostname === 'localhost' || base.hostname.endsWith('.localhost'))) {
  stop(`solo corre contra localhost o *.localhost, no contra ${base.origin}`);
}
const email = process.env.SETUP_CHECK_EMAIL || 'admin@bravik.example.test';
const password = process.env.SETUP_CHECK_PASSWORD || 'E2e-Seed-Pass-1!';
const shots = args.values.screenshots;
if (shots) mkdirSync(shots, { recursive: true });

/** Waits until the screen shows its data: no loading marks left and the DOM quiet. */
async function loaded(page) {
  await page.waitForLoadState('networkidle', { timeout: 30_000 }).catch(() => {});
  await page.evaluate(() => {
    window.__changed = performance.now();
    new MutationObserver(() => (window.__changed = performance.now())).observe(document.body, {
      subtree: true,
      childList: true,
      characterData: true,
    });
  });
  await page.waitForFunction(
    () => {
      const main = document.querySelector('main');
      return (
        !!main?.querySelector('h1, [role=alert]') &&
        !main.querySelector('[aria-busy=true]') &&
        !/Cargando/.test(main.innerText) &&
        performance.now() - window.__changed > 500
      );
    },
    undefined,
    { timeout: 30_000 },
  );
}

async function run() {
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ viewport: VIEWPORTS[0], serviceWorkers: 'block' });
    const page = await context.newPage();
    page.setDefaultNavigationTimeout(180_000);

    // Nothing may be written: besides reads, only signing in and refreshing the session leave the browser.
    const blocked = new Set();
    let state;
    await context.route('**/*', async (route) => {
      const request = route.request();
      const { pathname } = new URL(request.url());
      const change = request.method() === 'GET' && Object.entries(state?.answers ?? {}).find(([end]) => pathname.startsWith('/api/') && pathname.endsWith(end))?.[1];
      if (change) {
        const response = await route.fetch();
        return response.ok() ? route.fulfill({ response, json: change(await response.json()) }) : route.fulfill({ response });
      }
      if (['GET', 'HEAD', 'OPTIONS'].includes(request.method()) || ['/api/auth/login', '/api/auth/refresh'].includes(pathname)) return route.continue();
      blocked.add(`${request.method()} ${pathname}`);
      return route.abort();
    });

    try {
      await page.goto(new URL('/login', base).href);
    } catch (error) {
      return { code: 2, message: `la app no responde en ${base.origin}: ${error.message.split('\n')[0]}` };
    }
    try {
      await page.getByLabel('Correo electrónico').fill(email, { timeout: 30_000 });
      await page.getByLabel('Contraseña', { exact: true }).fill(password, { timeout: 30_000 });
      const answered = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/auth/login', { timeout: 120_000 });
      answered.catch(() => {});
      await page.getByRole('button', { name: 'Iniciar sesión' }).click({ timeout: 30_000 });
      if (!(await answered).ok()) throw new Error('login rejected');
      await page.waitForURL((url) => !['/login', '/inicio', '/dashboard'].includes(url.pathname), { timeout: 120_000 });
    } catch {
      const alert = await page.getByRole('alert').allInnerTexts().catch(() => []);
      return { code: 2, message: `no se pudo iniciar sesión como ${email}. ${alert.join(' ').trim()}` };
    }

    const tokens = appColorTokens();
    const fails = new Map();
    const add = (rule, what) => {
      if (!fails.has(rule)) fails.set(rule, new Set());
      fails.get(rule).add(what);
    };
    let screens = 0;
    let texts = 0;
    const marked = { boxes: 0, panels: 0, rows: 0 };
    for (const viewport of VIEWPORTS) {
      await page.setViewportSize(viewport);
      for (const [route, current] of routes.flatMap((r) => [undefined, ...(STATES[r] ?? [])].map((s) => [r, s]))) {
        state = current;
        const at = `${viewport.width} ${route}${state ? ` (${state.name})` : ''}`;
        await page.goto(new URL(route, base).href);
        await loaded(page).catch(() => add('pantalla cargada', `${at}: no terminó de cargar`));
        const landed = new URL(page.url());
        if (landed.origin !== base.origin || `${landed.pathname}${landed.search}` !== route) {
          add('pantalla cargada', `${at}: terminó en ${landed.pathname}${landed.search}`);
          continue;
        }
        if (state?.act) {
          await state.act(page).catch(async (error) => {
            if (shots) await page.screenshot({ path: path.join(shots, 'no-se-pudo-preparar.png') });
            throw new Error(`${at}: ${error.message}`);
          });
          await loaded(page).catch(() => add('pantalla cargada', `${at}: no terminó de cargar`));
        }
        if (shots) {
          const file = `${route.replace(/^\//, '').replaceAll('/', '-')}-${viewport.width}${state ? `-${state.name.normalize('NFD').replace(/[^a-z0-9]+/gi, '-')}` : ''}.png`;
          await page.screenshot({ path: path.join(shots, file), fullPage: true });
        }
        const result = await measureScreen(page, { tokens });
        screens++;
        texts += result.texts;
        for (const key of Object.keys(marked)) marked[key] += result.marked[key];
        for (const { rule, what } of result.violations) add(rule, `${at}: ${what}`);
      }
    }

    for (const rule of [...RULES, 'pantalla cargada']) {
      const found = [...(fails.get(rule) ?? [])];
      console.log(`${found.length ? 'FALLA' : 'ok   '} ${rule} (${found.length})`);
      for (const what of found.slice(0, EXAMPLES)) console.log(`        ${what}`);
    }
    console.log(`\n${screens} pantallas medidas (${routes.length} rutas, ${VIEWPORTS.length} tamaños), ${texts} textos medidos`);
    console.log(`Marcas medidas: ${marked.boxes} cajas, ${marked.panels} bloques azules, ${marked.rows} filas parejas`);
    if (blocked.size) console.log(`Pedidos de escritura bloqueados: ${[...blocked].join(', ')}`);
    const expected = routes.reduce((n, r) => n + 1 + (STATES[r]?.length ?? 0), 0) * VIEWPORTS.length;
    const ok = !fails.size && screens === expected;
    console.log(ok ? 'Todas las reglas se cumplen' : `${fails.size} reglas fallan`);
    return { code: ok ? 0 : 1 };
  } finally {
    await browser.close();
  }
}

const { code, message } = await run().catch((error) => ({ code: 2, message: error.message }));
if (message) console.error(`check-rules: ${message}`);
process.exitCode = code;
