// Opens every artboard at its size and at 1280: node design/sellium-whatsapp/src/check.cjs (screenshots in /tmp/t29-shots).
const path = require('path');
const fs = require('fs');
const dir = path.join(__dirname, '..');
const { chromium } = require(path.join(dir, '../../apps/web/node_modules/@playwright/test'));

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
  fs.mkdirSync('/tmp/t29-shots', { recursive: true });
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
      await page.screenshot({ path: `/tmp/t29-shots/${tag}.png` });
      await page.screenshot({ path: `/tmp/t29-shots/${tag}-full.png`, fullPage: true });
      const all = [...new Set([...out, ...errors.map((e) => 'console ' + e)])];
      bad += all.length;
      console.log(tag, all.length ? '\n  ' + all.join('\n  ') : 'ok');
      await page.close();
    }
  }
  // Interactions: steps, copy, test, windows, switch.
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  const open = (f) => page.goto('file://' + path.join(dir, f));
  const click = (name) => page.getByRole('button', { name, exact: true }).first().click();
  await open('01-sin-conectar.html');
  await click('Conectar WhatsApp');
  await click('Guardar y seguir');
  await click('Crear nueva: Clave de acceso');
  await page.screenshot({ path: '/tmp/t29-shots/x-ventana-credencial.png' });
  await page.keyboard.press('Escape');
  await click('Guardar y seguir');
  await click('Copiar: dirección');
  await click('Probar conexión');
  await click('Probar de nuevo');
  await page.screenshot({ path: '/tmp/t29-shots/x-paso3-todo-bien.png' });
  await click('Terminar');
  await click('Pausar');
  await page.screenshot({ path: '/tmp/t29-shots/x-ventana-pausar.png' });
  await page.keyboard.press('Escape');
  await open('06-clave-rechazada.html');
  await click('Cargar una clave nueva');
  await page.screenshot({ path: '/tmp/t29-shots/x-ventana-clave.png' });
  await click('Guardar y probar');
  await open('12-celular-quien-contesta.html');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('switch').click();
  await page.screenshot({ path: '/tmp/t29-shots/x-celular-apagar.png' });
  await click('Guardar cambios');
  await page.getByRole('switch').click();
  await click('Probar');
  console.log('interactions', errors.length ? errors : 'ok');
  await browser.close();
  process.exit(bad || errors.length ? 1 : 0);
})();
