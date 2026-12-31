// Boards made from the REAL screens. Run inside apps/web of a worktree with scripts/dev/vantios-demo.sh up (web 3079).
import { createRequire } from 'module';
import fs from 'fs';
const { chromium } = createRequire(process.cwd() + '/')('playwright');
const OUT = process.env.OUT, PNG = '/tmp/lab-publicar'; fs.mkdirSync(PNG, { recursive: true });
const base = 'http://bravik.localhost:3079', USED = 'openai/gpt-6-luna';
const P = '/setup/laboratorio/agentes?agente=arconte-reading&vista=';
const RULE = '- "moneda" es el código ISO (ARS, USD, EUR). En un comprobante argentino el signo "$" solo es ARS. Si no figura ningún símbolo ni moneda, es null.';
const NEW = '- "moneda" es el código ISO (ARS, USD, EUR). En un comprobante argentino el signo "$" solo es ARS. Si el comprobante menciona dólares pero aclara que está expresado en pesos, es ARS. Si no figura ningún símbolo ni moneda, es ARS cuando el emisor es argentino (muestra CUIT) y null cuando es del exterior.';
const HEAD = '- El proveedor es quien EMITE el comprobante; el comprador es quien lo recibe.\n';
const current = { rules: HEAD + RULE }, tried = HEAD + NEW;
const at = '2026-12-30T18:00:00Z';
const lastTest = (verdict) => ({ id: 't1', status: 'finished', verdict, createdAt: at });
const list = { current, versions: [
  { id: 'v1', name: 'Moneda en pesos', rules: tried, revision: 3, createdAt: at, updatedAt: at, lastTest: lastTest('better') },
  { id: 'v2', name: 'Vacío en vez de 0,00', rules: current.rules + '\n- Un importe que no figura es null, nunca 0.', revision: 1, createdAt: at, updatedAt: '2026-12-29T18:00:00Z', lastTest: lastTest('no-difference') } ] };
const summary = { id: 't1', usedModel: USED, triedModel: USED, instructions: { id: 'v1', name: 'Moneda en pesos' }, group: 'reserved', status: 'finished', verdict: 'better', reason: 'wins-more', cases: 30, invoices: 30, readingsDone: 180, readingsTotal: 180, costMicroUsd: 150000, unknownCosts: 0, maxCostCents: 500, createdAt: at, casesFrom: 'group', models: [{ model: USED, verdict: 'better', reason: 'wins-more' }] };
const ver = (o) => ({ model: USED, passed: 19, readings: 90, connectionErrors: 0, sentToReview: 31, silentErrors: 1, silentInvoices: 1, silentUpperPerMille: 172, medianCostMicroUsd: 850, medianLatencyMs: 6400, slowLatencyMs: 9100, ...o });
const used = ver({}), after = ver({ passed: 26, sentToReview: 8, silentErrors: 0, silentInvoices: 0, silentUpperPerMille: 95 });
const fields = [{ field: 'currency', used: 27, tried: 0, serious: true, onlyInforms: false }, { field: 'lines', used: 9, tried: 9, serious: false, onlyInforms: false }];
const inv = (id, name, n, up, tp, uf, tf, ul = [], tl = []) => ({ id, fileName: id + '.pdf', supplierName: name, documentType: 'Factura', letter: 'A', pointOfSale: '0003', documentNumber: n, severe: false, usedPassed: up, usedRead: 3, usedFailed: uf, usedLines: ul, triedPassed: tp, triedRead: 3, triedFailed: tf, models: [{ model: USED, passed: tp, read: 3, failed: tf, lines: tl }] });
const cases = [inv('a', 'Ferretería Norte', '00012044', 0, 3, ['currency'], []), inv('b', 'Maderas del Sur', '00003381', 0, 3, ['currency'], []), inv('c', 'Repuestos Austral', '00045120', 0, 3, ['currency'], []), inv('d', 'Mayorista Central', '00020981', 0, 0, ['lines'], ['lines'], ['vatRate'], ['vatRate'])];
const detail = { summary, comparable: 30, won: 7, lost: 0, marginPoints: 10, used, tried: after, fields, cases, instructionsRules: { current: current.rules, tried }, results: [{ model: USED, verdict: 'better', reason: 'wins-more', comparable: 30, won: 7, lost: 0, used, tried: after, fields }] };

/** Runs in the page: what is new over the real screen. */
function draw({ board, NEW, RULE }) {
  const h = (s) => { const t = document.createElement('template'); t.innerHTML = s.trim(); return t.content; };
  const btn = 'inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-border-subtle bg-surface px-3 py-1 text-sm font-semibold text-text-main sm:min-h-9';
  const main = 'inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-primary px-3 py-1 text-sm font-semibold text-surface shadow-sm sm:min-h-9';
  document.querySelectorAll('nextjs-portal').forEach((e) => e.remove());
  if (board === 'resultado') {
    const header = document.querySelector('h1').closest('header');
    header.append(h(`<div class="flex flex-wrap items-center gap-2"><button type="button" class="${main}">Publicar en Arconte</button></div>`));
  }
  if (board === 'confirmar') {
    const d = document.querySelector('[role=dialog],[role=alertdialog]');
    const rule = (label, html) => `<div class="space-y-1 rounded-lg border border-border-subtle p-3"><p class="text-xs font-semibold text-text-muted">${label}</p><p class="text-sm text-text-main">${html}</p></div>`;
    const ins = (t) => `<ins class="bg-status-success-soft font-semibold text-status-success underline">${t}</ins>`;
    const title = d.querySelector('h2'); title.textContent = '¿Publicar «Moneda en pesos» en Arconte?';
    const desc = [...d.querySelectorAll('p')].find((p) => p !== title && p.textContent.trim());
    desc.textContent = 'Arconte va a leer así desde la próxima factura de Bravik. Lo que ya leyó no cambia.';
    const body = h(`<div class="space-y-3 px-6 py-5" id="qp"><p class="text-sm text-text-main"><strong>Conviene:</strong> en 30 facturas gana 7 y no pierde ninguna.</p>${rule('Qué cambia: «moneda»', `… el signo "$" solo es ARS. ${ins('Si el comprobante menciona dólares pero aclara que está expresado en pesos, es ARS.')} Si no figura ningún símbolo ni moneda, es ${ins('ARS cuando el emisor es argentino (muestra CUIT) y')} null ${ins('cuando es del exterior')}.`)}<p class="text-sm text-text-main">Podés volver a las anteriores cuando quieras.</p></div>`);
    const buttons = [...d.querySelectorAll('button')]; const ok = buttons.find((x) => x.textContent.trim() === 'Eliminar');
    ok.textContent = 'Publicar'; ok.className = main;
    let foot = ok.parentElement; while (foot.parentElement !== d && !foot.previousElementSibling) foot = foot.parentElement;
    for (const e of [...d.querySelectorAll('div')]) if (!e.textContent.trim() && !e.querySelector('svg,button')) e.remove();
    foot.before(body);
  }
  if (board === 'publicada') {
    const badge = [...document.querySelectorAll('span')].find((s) => s.textContent.trim() === 'En uso' && !s.children.length);
    const row = (t) => [...document.querySelectorAll('tr,li')].find((r) => r.textContent.includes(t) && !r.querySelector('tr,li'));
    const mine = row('Moneda en pesos'), old = row('Las de hoy');
    const name = [...mine.querySelectorAll('button')].find((x) => x.textContent.trim() === 'Moneda en pesos');
    const wrap = document.createElement('span'); wrap.className = 'flex flex-wrap items-center gap-2'; name.before(wrap); wrap.append(name, badge.cloneNode(true));
    wrap.after(h('<span class="mt-1 block text-sm font-normal text-text-muted">Publicada el 30/12/2026 por Facundo Gayoso</span>'));
    badge.remove();
    [...old.querySelectorAll('button')].find((x) => x.textContent.trim() === 'Las de hoy').textContent = 'Las originales';
    const cells = old.querySelectorAll('td'); const go = h(`<button type="button" class="${btn}">Volver a estas</button>`);
    if (cells.length) cells[cells.length - 1].replaceChildren(go); else old.append(go);
    const status = h('<p role="status" class="text-sm text-text-main">«Moneda en pesos» publicada. Arconte ya lee con estas instrucciones.</p>');
    const panel = mine.closest('section') ?? mine.closest('table').parentElement; status.firstElementChild.classList.add('mb-3'); panel.before(status);
    const cols = mine.closest('table').querySelectorAll('col'); if (cols.length) { cols[cols.length - 1].style.width = '170px'; cols[cols.length - 3].style.width = '230px'; }
    // The version in use goes first.
    old.parentElement.prepend(mine);
  }
}

async function pack() {
  const data = async (u) => { try { const b = await (await fetch(u)).blob(); return await new Promise((r) => { const f = new FileReader(); f.onload = () => r(f.result); f.readAsDataURL(b); }); } catch { return ''; } };
  let css = ''; for (const s of document.styleSheets) { let rs; try { rs = [...s.cssRules]; } catch { continue; } for (const r of rs) { if (r.type === 5) continue; css += r.cssText + '\n'; } }
  for (const el of document.querySelectorAll('input,select,textarea')) { if (el.tagName === 'INPUT' && el.type !== 'radio' && el.type !== 'checkbox') el.setAttribute('value', el.value); }
  for (const i of document.images) { i.src = await data(i.currentSrc || i.src); i.removeAttribute('srcset'); }
  const c = document.documentElement.cloneNode(true);
  c.querySelectorAll('script,link,style,noscript,template,meta[name^=next],next-route-announcer,nextjs-portal').forEach((e) => e.remove());
  c.querySelectorAll('a[href]').forEach((a) => a.setAttribute('href', '#'));
  const st = document.createElement('style'); st.textContent = css.replace(/url\((?!["']?data:)[^)]*\)/g, 'none') + '\n@media (prefers-reduced-motion: reduce){*{transition:none!important}}\n*,*::before,*::after{animation:none!important}'; c.querySelector('head').append(st);
  return '<!doctype html>\n' + c.outerHTML;
}

const b = await chromium.launch({ args: ['--host-resolver-rules=MAP *.localhost 127.0.0.1'] });
const p = await (await b.newContext({ locale: 'es-AR', viewport: { width: 1440, height: 900 } })).newPage();
await p.goto(base + '/login', { waitUntil: 'networkidle' });
await p.fill('input[type=email]', 'admin@bravik.example.test'); await p.fill('input[type=password]', 'E2e-Seed-Pass-1!'); await p.keyboard.press('Enter');
await p.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 60000 });
await p.route('**/api/setup/lab/instructions*', (r) => r.fulfill({ json: list }));
await p.route('**/api/setup/lab/tests/t1', (r) => r.fulfill({ json: detail }));
for (const [name, board, width, height, url] of [
  ['01-resultado', 'resultado', 1440, 1100, P + 'pruebas&prueba=t1'],
  ['02-confirmar', 'confirmar', 1440, 900, P + 'instrucciones'],
  ['03-publicada', 'publicada', 1440, 700, P + 'instrucciones'],
]) {
  await p.setViewportSize({ width, height });
  if (board === 'confirmar') {
    // The real window of the system, over the result.
    await p.goto(base + url); await p.getByRole('button', { name: /Moneda en pesos/ }).first().waitFor({ timeout: 60000 });
    await p.locator('button[aria-haspopup]').filter({ hasNot: p.locator('nav *') }).last().waitFor();
    await p.getByRole('row', { name: /Moneda en pesos/ }).locator('button[aria-haspopup]').click(); await p.getByRole('menuitem', { name: 'Eliminar' }).click();
    await p.getByRole('dialog').or(p.getByRole('alertdialog')).first().waitFor();
  } else { await p.goto(base + url); await p.getByText(board === 'resultado' ? 'Facturas con fallas' : 'Moneda en pesos').first().waitFor({ timeout: 60000 }); }
  await p.waitForTimeout(1500);
  await p.evaluate(draw, { board, NEW, RULE }); await p.waitForTimeout(200);
  if (board === 'confirmar') {
    const over = await p.evaluate(() => { let e = document.querySelector('[role=dialog],[role=alertdialog]'); while (e.parentElement !== document.body) e = e.parentElement; return e.outerHTML; });
    await p.goto(base + P + 'pruebas&prueba=t1'); await p.getByText('Facturas con fallas').first().waitFor({ timeout: 60000 }); await p.waitForTimeout(1000);
    await p.evaluate(draw, { board: 'resultado', NEW, RULE });
    await p.evaluate((html) => { const t = document.createElement('template'); t.innerHTML = '<div aria-hidden="true" style="position:fixed;inset:0;z-index:60;background:rgb(0 0 0 / .5)"></div>' + html; const o = t.content.lastElementChild; document.body.append(t.content); o.style.zIndex = 61; document.documentElement.style.overflow = 'hidden'; }, over);
  }
  fs.writeFileSync(`${OUT}/${name}.html`, await p.evaluate(pack));
  const q = await b.newPage({ viewport: { width, height } }); await q.goto('file://' + `${OUT}/${name}.html`); await q.screenshot({ path: `${PNG}/${name}.png` });
  console.log(name, 'overflow', await q.evaluate(() => document.documentElement.scrollWidth - innerWidth), 'alto', await q.evaluate(() => document.documentElement.scrollHeight)); await q.close();
}
await b.close();
