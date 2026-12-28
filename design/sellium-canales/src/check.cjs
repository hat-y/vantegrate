// Opens every artboard at its size and at 1280: node design/sellium-canales/src/check.cjs (screenshots in /tmp/t30-shots).
const path = require('path');
const fs = require('fs');
const dir = path.join(__dirname, '..');
const { chromium } = require(process.env.PLAYWRIGHT_FROM || path.join(dir, '../../apps/web/node_modules/@playwright/test'));

const audit = (phone) => {
  const out = [];
  const de = document.documentElement;
  if (de.scrollWidth > de.clientWidth) out.push(`horizontal scroll ${de.scrollWidth}>${de.clientWidth}`);
  const seen = (e) => { const r = e.getBoundingClientRect(); return r.width > 1 && r.height > 1 && getComputedStyle(e).visibility !== 'hidden'; };
  const name = (e) => `${e.tagName.toLowerCase()} «${(e.getAttribute('aria-label') || e.textContent || e.id).trim().slice(0, 40)}»`;
  const controls = [...document.querySelectorAll('a[href],button,input,select')].filter(seen);
  for (const e of controls) {
    const box = e.type === 'radio' ? e.closest('label') : e;
    const r = box.getBoundingClientRect();
    const min = phone ? 44 : 24;
    if (r.height < min - 0.5 || r.width < min - 0.5) out.push(`target ${Math.round(r.width)}x${Math.round(r.height)} ${name(e)}`);
    if (r.right > de.clientWidth + 0.5) out.push(`outside ${name(e)}`);
  }
  const flat = controls.filter((e) => !e.closest('.save,#toast'));
  for (let a = 0; a < flat.length; a++) for (let b = a + 1; b < flat.length; b++) {
    const x = flat[a].getBoundingClientRect(), y = flat[b].getBoundingClientRect();
    if (flat[a].closest('.side,.top') !== flat[b].closest('.side,.top')) continue;
    if (flat[a].closest('#layer') !== flat[b].closest('#layer')) continue; // a window sits over the page
    if (Math.min(x.right, y.right) - Math.max(x.left, y.left) > 1 && Math.min(x.bottom, y.bottom) - Math.max(x.top, y.top) > 1)
      out.push(`overlap ${name(flat[a])} / ${name(flat[b])}`);
  }
  const rgb = (c) => c.match(/[\d.]+/g).map(Number);
  const lum = ([r, g, b]) => [r, g, b].map((v) => (v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4).reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0);
  const bg = (e) => { for (; e; e = e.parentElement) { const c = rgb(getComputedStyle(e).backgroundColor); if (c[3] !== 0) return c; } return [255, 255, 255]; };
  for (const e of document.querySelectorAll('body *')) {
    if (!seen(e) || e.closest('svg,option,select,:disabled,.sr') || ![...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())) continue;
    const [a, b] = [lum(rgb(getComputedStyle(e).color)), lum(bg(e))].sort((p, q) => q - p);
    const ratio = (a + 0.05) / (b + 0.05);
    if (ratio < 4.5) out.push(`contrast ${ratio.toFixed(2)} ${name(e)}`);
    if (e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).display !== 'inline') out.push(`clipped ${name(e)}`);
  }
  if (document.querySelectorAll('h1').length !== 1) out.push('h1 count');
  if (document.querySelectorAll('.panel').length > 1) out.push('more than one navy panel');
  return out;
};

(async () => {
  fs.mkdirSync('/tmp/t30-shots', { recursive: true });
  const boards = JSON.parse(fs.readFileSync(path.join(dir, 'design.json'))).artboards;
  const browser = await chromium.launch({ channel: 'chromium' });
  let bad = 0;
  for (const b of boards) {
    const sizes = [[b.width, b.height]].concat(b.width === 1280 ? [] : [[1280, 800]]);
    for (const [width, height] of sizes) {
      const page = await browser.newPage({ viewport: { width, height } });
      const errors = [];
      page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
      page.on('pageerror', (e) => errors.push(e.message));
      await page.goto('file://' + path.join(dir, b.file));
      await page.evaluate(() => document.fonts.ready);
      const out = await page.evaluate(audit, width < 920);
      // Every control shows its focus when reached with the keyboard.
      for (let k = 0; k < 60; k++) {
        await page.keyboard.press('Tab');
        const hidden = await page.evaluate(() => {
          const e = document.activeElement;
          return e && e !== document.body && getComputedStyle(e).outlineStyle === 'none' ? e.outerHTML.slice(0, 80) : '';
        });
        if (hidden) out.push('no focus ring ' + hidden);
      }
      await page.evaluate(() => { document.activeElement?.blur(); window.scrollTo(0, 0); });
      const tag = `${b.file.replace('.html', '')}@${width}`;
      await page.screenshot({ path: `/tmp/t30-shots/${tag}.png` });
      await page.screenshot({ path: `/tmp/t30-shots/${tag}-full.png`, fullPage: true });
      const all = [...new Set([...out, ...errors.map((e) => 'console ' + e)])];
      bad += all.length;
      console.log(tag, all.length ? '\n  ' + all.join('\n  ') : 'ok');
      await page.close();
    }
  }
  // Interactions: list to detail, add to detail, windows (focus trap and Escape), saving, both widths.
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  const open = (f) => page.goto('file://' + path.join(dir, f));
  const click = (name) => page.getByRole('button', { name, exact: true }).first().click();
  const link = (name) => page.getByRole('link', { name }).first().click();
  const shot = (n) => page.screenshot({ path: `/tmp/t30-shots/x-${n}.png`, fullPage: true });
  const expect = (cond, what) => { if (!cond) errors.push('expected: ' + what); };
  const h1 = () => page.locator('h1').innerText();
  const inWindow = () => page.evaluate(() => !!document.activeElement.closest('.modal'));
  const trap = async () => {
    for (let k = 0; k < 12; k++) { await page.keyboard.press(k < 8 ? 'Tab' : 'Shift+Tab'); expect(await inWindow(), 'focus stays in the window'); }
    await page.keyboard.press('Escape');
    expect(!(await page.locator('.modal').count()), 'Escape closes the window');
  };

  await open('01-sin-canales.html');
  await click('Agregar canal');
  await trap();
  expect(await page.evaluate(() => document.activeElement.textContent.includes('Agregar canal')), 'focus goes back to the opener');
  await click('Agregar canal');
  await page.locator('.type', { hasText: 'WhatsApp' }).click();
  await click('Guardar y seguir');
  await click('Crear nueva: Clave de acceso');
  await shot('ventana-credencial');
  await trap();
  await click('Guardar y seguir');
  await click('Conectar');
  await shot('paso3-falta-mensaje');
  await click('Probar de nuevo');
  await shot('paso3-todo-bien');
  await click('Terminar');
  expect(await h1() === 'Ventas Rosario', 'the new WhatsApp channel opens its detail');
  await link('Canales');
  expect(await page.locator('tbody tr').count() === 1, 'one channel in the list');
  await click('Agregar canal');
  await page.locator('.type', { hasText: 'Chat web' }).click();
  await page.getByLabel('Agregar otro sitio').fill('tienda.bravik.example');
  await click('Agregar');
  expect(await page.locator('.domains li').count() === 2, 'a second site');
  await click('Quitar: tienda.bravik.example');
  expect(await page.locator('.domains li').count() === 1, 'site removed');
  await page.getByLabel('Agregar otro sitio').fill('no es un sitio');
  await click('Agregar');
  expect(await page.getByRole('alert').count() === 1, 'a bad site is rejected');
  await click('Guardar y seguir');
  await click('Copiar: código');
  await click('Copiar instrucciones');
  await click('Probar conexión');
  await click('Probar de nuevo');
  await click('Terminar');
  expect(await h1() === 'Sitio web', 'the chat opens its detail');

  await open('02-lista.html');
  await page.getByLabel('Buscar un canal').fill('post');
  expect(await page.locator('tbody tr').count() === 1, 'search filters');
  await page.getByLabel('Buscar un canal').fill('');
  await page.locator('tbody tr').nth(1).locator('td').nth(3).click();
  expect(await h1() === 'Postventa', 'a row opens its detail');
  await page.getByRole('radio', { name: /El asistente/ }).check();
  expect(await page.locator('.save').count() === 1, 'save bar');
  await shot('sin-guardar');
  await link('Canales');
  await trap();
  await click('Guardar cambios');
  await link('Asistente del chat');
  expect(await page.getByRole('link', { name: 'Ver canal: Postventa' }).count() === 1, 'Postventa is answered by the assistant');
  await click('Probar');
  await link('Ver canal: Ventas Rosario');
  await click('Probar conexión');
  await click('Cambiar: clave de acceso');
  await shot('ventana-cambiar');
  await trap();
  await click('Desconectar');
  await shot('ventana-desconectar');
  await page.locator('.modal footer').getByRole('button', { name: 'Desconectar' }).click();
  expect(await page.locator('tbody tr').count() === 2, 'disconnected channel leaves the list');

  await open('19-lista-sin-terminar.html');
  await link('Ventas Córdoba');
  expect(await h1() === 'Agregar WhatsApp' && await page.getByText('Crear nueva').count() > 0, 'an unfinished channel opens where it was left');
  await click('Salir y seguir después');
  expect(await page.locator('tbody tr').count() === 4, 'leaving keeps it once in the list');
  await link('Asistente del chat');
  expect(await page.getByRole('link', { name: /Ver canal:/ }).count() === 2, 'an unfinished channel is not answered');

  await open('07-whatsapp-a-mano.html');
  await click('Copiar: dirección');
  await click('Probar de nuevo');
  await open('09-clave-rechazada.html');
  await click('Cargar una clave nueva');
  await click('Guardar y probar');
  expect(!(await page.locator('.panel').count()), 'panel leaves once the key works');
  await open('14-solo-lectura.html');
  expect(!(await page.getByRole('button', { name: 'Agregar canal' }).count()), 'read only cannot add');
  await link('Ventas Rosario');
  expect(await page.locator('main input:enabled, main button').count() === 0, 'read only detail has no actions');
  await shot('solo-lectura-detalle');

  await page.setViewportSize({ width: 390, height: 844 });
  await open('15-celular-lista.html');
  await link('Sitio web');
  await page.getByRole('radio', { name: /Solo personas/ }).check();
  await shot('celular-sin-guardar');
  await click('Guardar cambios');
  console.log('interactions', errors.length ? errors : 'ok');
  await browser.close();
  process.exit(bad || errors.length ? 1 : 0);
})();
