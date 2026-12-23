// Measures every screen of the prototype against reglas.md. Run: node design/setup-combinado/check-rules.cjs
const path = require('path');
const fs = require('fs');
const { chromium } = require(path.join(__dirname, '../../apps/web/node_modules/playwright'));
const TOKENS = [...new Set((fs.readFileSync(path.join(__dirname, '../system.md'), 'utf8').match(/#[0-9A-Fa-f]{6}/g) || []).map((x) => x.toUpperCase()))];
const SCALE = { 12: 16, 14: 20, 16: 24, 20: 28, 24: 32, 30: 36 };
(async () => {
  const file = fs.readdirSync(__dirname).find((f) => /resumen-laptop\.html$/.test(f));
  const browser = await chromium.launch();
  const fails = {};
  const add = (rule, what) => (fails[rule] ??= new Set()).add(what);
  let screens = 0, texts = 0;
  for (const [w, h] of [[1440, 900], [1280, 800], [390, 844]]) {
    const page = await browser.newPage({ viewport: { width: w, height: h } });
    page.on('pageerror', (e) => add('sin errores', e.message));
    await page.goto('file://' + path.join(__dirname, file));
    for (const id of await page.evaluate(() => [...Object.keys(P), ...Object.keys(M).map((k) => 'm:' + k)])) {
      await page.evaluate((i) => { closeM(); if (i.startsWith('m:')) { go(M[i.slice(2)].p); openM(i.slice(2)); } else go(i); }, id);
      await page.waitForTimeout(260);
      screens++;
      const r = await page.evaluate(({ SCALE, TOKENS, phone }) => {
        const out = [];
        const bad = (rule, what) => out.push([rule, what]);
        const det = document.querySelector('.det');
        const vis = (e) => e.offsetWidth && e.checkVisibility();
        const rgb = (s) => { const m = s.match(/[\d.]+/g).map(Number); return m.length < 4 ? [...m, 1] : m; };
        const lum = (c) => { const a = c.map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * a[0] + 0.7152 * a[1] + 0.0722 * a[2]; };
        const back = (e) => { const st = []; for (; e; e = e.parentElement) { const c = rgb(getComputedStyle(e).backgroundColor); if (c[3] > 0) { st.push(c); if (c[3] === 1) break; } } let o = [255, 255, 255]; for (const c of st.reverse()) o = o.map((v, k) => v * (1 - c[3]) + c[k] * c[3]); return o; };
        const all = [...document.querySelectorAll(document.querySelector('.mdl') ? '.mdl *' : '.det *, .lst *')].filter(vis);
        const text = all.filter((e) => !e.closest('svg') && [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim()));
        for (const e of text) {
          const c = getComputedStyle(e), fs = parseFloat(c.fontSize), t = e.textContent.trim().slice(0, 28);
          if (!SCALE[fs]) bad('letra', `${fs}px «${t}»`);
          else if (e.tagName !== 'EM' && Math.abs(parseFloat(c.lineHeight) - SCALE[fs]) > 0.5) bad('interlineado', `${fs}/${c.lineHeight} «${t}»`);
          if (!['400', '600', '700'].includes(c.fontWeight)) bad('grosor', `${c.fontWeight} «${t}»`);
          const a = lum(rgb(c.color).slice(0, 3)), b = lum(back(e));
          if ((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05) < 4.5) bad('contraste', t);
          const rg = document.createRange(); rg.selectNodeContents(e);
          const tops = [...new Set([...rg.getClientRects()].map((x) => Math.round(x.top)))].length;
          if (tops > 1 && e.textContent.trim().length / tops > 75) bad('largo de línea', t);
        }
        const hex = (s) => { const m = s.match(/[\d.]+/g); return !m || (m.length > 3 && +m[3] < 1) ? null : '#' + m.slice(0, 3).map((x) => (+x).toString(16).padStart(2, '0')).join('').toUpperCase(); };
        for (const e of all) {
          if (e.closest('.ph,svg')) continue;
          const c = getComputedStyle(e), used = [c.backgroundColor];
          if (text.includes(e)) used.push(c.color);
          if (parseFloat(c.borderTopWidth)) used.push(c.borderTopColor);
          for (const u of used) { const h = hex(u); if (h && !TOKENS.includes(h)) bad('color de la paleta', `${h} .${e.className || e.tagName}`); }
        }
        for (const e of all) {
          const c = getComputedStyle(e);
          if (e.closest('svg')) continue;
          for (const k of ['paddingTop', 'paddingLeft', 'marginTop', 'marginBottom', 'rowGap', 'columnGap']) {
            const v = Math.abs(parseFloat(c[k]) || 0);
            if (v > 2 && v % 4 > 0.1 && c.marginLeft !== 'auto' && e.matches('.nv,.tri,.wc,.grp,.w2,.g22,.wa,.cpy,.mb,.st4,.r,.rl button,.kp,.it,.ar')) bad('espacios de 4', `${k} ${v} .${e.className}`);
          }
        }
        for (const e of [...document.querySelectorAll('.det button, .mdl button, .det select, .det input')].filter(vis)) { const b = e.getBoundingClientRect(); if (b.right > innerWidth + 1 || b.left < -1) bad('nada fuera de la pantalla', (e.ariaLabel || e.textContent).trim().slice(0, 24)); }
        for (const e of text) for (const n of e.childNodes) { if (n.nodeType !== 3) continue; for (const m of n.textContent.matchAll(/\S+/g)) { const g = document.createRange(); g.setStart(n, m.index); g.setEnd(n, m.index + m[0].length); if (new Set([...g.getClientRects()].map((x) => Math.round(x.top))).size > 1 && !/[-/]/.test(m[0])) bad('palabra entera', m[0].slice(0, 30)); } }
        const pen = document.createElement('canvas').getContext('2d');
        for (const e of [...document.querySelectorAll('.det input[placeholder], .mdl input[placeholder]')].filter(vis)) { const c = getComputedStyle(e); pen.font = `${c.fontWeight} ${c.fontSize} ${c.fontFamily}`; if (pen.measureText(e.placeholder).width > e.clientWidth - parseFloat(c.paddingLeft) - parseFloat(c.paddingRight)) bad('texto de ayuda entero', e.placeholder); }
        const hs = [...det.querySelectorAll('h1,h2,h3,h4')].filter(vis).map((x) => +x.tagName[1]);
        if (hs.filter((x) => x === 1).length !== 1 || hs[0] !== 1) bad('un solo título', String(hs));
        hs.forEach((x, i) => { if (i && x - hs[i - 1] > 1) bad('orden de títulos', String(hs)); });
        if ([...det.querySelectorAll('.nv,.tri,.cpy')].filter(vis).length > 1) bad('un bloque azul', '');
        if (document.documentElement.scrollWidth > innerWidth) bad('sin desborde', '');
        for (const g of [...det.querySelectorAll('.g22')].filter(vis)) {
          const rows = {}; for (const k of g.children) { const b = k.getBoundingClientRect(); (rows[Math.round(b.top)] ??= []).push(Math.round(b.height)); }
          if (Object.values(rows).some((x) => Math.max(...x) - Math.min(...x) > 1)) bad('filas parejas', JSON.stringify(rows));
        }
        for (const x of [...det.querySelectorAll('table')].filter(vis)) if (!x.closest('.lst2')) bad('tabla por defecto', x.textContent.slice(0, 30));
        for (const box of [...det.querySelectorAll('.lst2,.wc,.mb,.grp')].filter((x) => vis(x) && !x.parentElement.closest('.lst2'))) {
          const left = box.getBoundingClientRect().left;
          const xs = [...box.querySelectorAll('*')].filter((e) => vis(e) && !e.closest('svg') && !e.closest('.seg') && (e.matches('.search,.q,.im,.ph,.av2,.n,.dr,input:not([role=switch]),textarea') || [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim()))).map((e) => { if (e.matches('textarea')) return left + 1 + parseFloat(getComputedStyle(e).paddingLeft); if (e.matches('.search,.q,.im,.ph,.av2,.n,.dr,input')) return e.getBoundingClientRect().left; const g = document.createRange(); g.selectNodeContents(e); return g.getBoundingClientRect().left; }).filter((x) => x > left - 4);
          if (!xs.length || box.querySelector('.seg')) continue;
          const d = Math.min(...xs) - left - (box.matches('.grp') && getComputedStyle(box).borderLeftWidth === '0px' ? 0 : 1);
          const want = phone ? 16 : 20;
          if (Math.abs(d - want) > 2) bad('margen interno', `${Math.round(d)} en ${box.className} «${box.textContent.trim().slice(0, 18)}»`);
        }
        const inLeft = det.querySelector('h1').closest('.in').getBoundingClientRect().left + parseFloat(getComputedStyle(det.querySelector('.in')).paddingLeft);
        for (const e of [...det.querySelectorAll('.st4 > header h2,.lsx > h2,.hd:not(.vh) h1')].filter(vis)) { const g = document.createRange(); g.selectNodeContents(e); if (Math.abs(g.getBoundingClientRect().left - inLeft) > 1) bad('títulos alineados', e.textContent.slice(0, 24)); }
        for (const e of [...document.querySelectorAll('.det .sw i')].filter((x) => x.closest('.sw').checkVisibility())) { const a = e.getBoundingClientRect(), b = (e.closest('td') || e.closest('.r')).getBoundingClientRect(); if (a.width < 40 || a.top < b.top || a.bottom > b.bottom) bad('interruptor visible', e.closest('.r,tr').textContent.trim().slice(0, 24)); }
        for (const e of [...det.querySelectorAll('input[type=radio]')]) if (e.checkVisibility() && +getComputedStyle(e).opacity < 1) bad('opción visible', e.closest('label').textContent.trim().slice(0, 24));
        const dlg = document.querySelector('[role=dialog]');
        if (dlg) {
          const b = dlg.getBoundingClientRect();
          if (b.top < 0 || b.bottom > innerHeight + 1) bad('ventana entera en pantalla', String(b.height));
          if (!dlg.querySelector('#md')?.textContent.trim()) bad('ventana con descripción', '');
          if (!dlg.querySelector('[aria-label=Cerrar]')) bad('ventana con cierre', '');
        }
        const min = phone ? 44 : 24;
        for (const e of [...(document.querySelector('[role=dialog]') || det).querySelectorAll('button, input, a')].filter(vis)) {
          e.scrollIntoView({ block: 'center' });
          const b = e.getBoundingClientRect(), x = b.left + b.width / 2, y = b.top + b.height / 2, d = min / 2 - 1;
          const label = e.closest('label') || e;
          const hit = (dy) => { const t = document.elementFromPoint(x, y + dy); return t && (label.contains(t) || t === e); };
          if (!hit(-d) || !hit(d)) bad('área de toque', `${Math.round(b.height)}px ${e.type || ''} «${(e.ariaLabel || e.textContent).trim().slice(0, 24)}»`);
        }
        return { out, n: text.length };
      }, { SCALE, TOKENS, phone: w < 500 });
      texts += r.n;
      for (const [rule, what] of r.out) add(rule, `${w} ${id}: ${what}`);
    }
    await page.close();
  }
  // The same figure must be the same on every screen.
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await page.goto('file://' + path.join(__dirname, file));
  const N = await page.evaluate(() => {
    const num = (x) => parseFloat(x.replace(/[^\d,]/g, '').replace(',', '.'));
    const at = (id, f) => { go(id); return f(document.querySelector('.det')); };
    const bars = (d, title) => { const c = [...d.querySelectorAll('.wc')].find((x) => x.querySelector('h2')?.textContent === title); return [...c.querySelectorAll('.hb b')].map((b) => num(b.textContent)); };
    const kpi = (d, label) => num([...d.querySelectorAll('.kp button')].find((x) => x.querySelector('.l').textContent === label).querySelector('b').textContent);
    const sum = (a) => +a.reduce((x, y) => x + y, 0).toFixed(2);
    const row = (d, col) => [...d.querySelector('table').querySelectorAll('tbody tr')].map((r) => num(r.children[col].textContent) || 0);
    const r = {};
    const docs = at('ra', (d) => kpi(d, 'Documentos recibidos'));
    const mail = at('ra', (d) => bars(d, 'Cómo llegaron')[0]);
    const money = 19, chats = 218, talks = 212;
    r['documentos por canal'] = [docs, at('ra', (d) => sum(bars(d, 'Cómo llegaron')))];
    r['documentos por estado'] = [docs, at('ra', (d) => sum(bars(d, 'En qué están')))];
    r['documentos en Canales'] = [docs, at('canales', (d) => sum(bars(d, 'Llegaron este mes')))];
    r['documentos en Lectura'] = [docs, at('lectura', (d) => sum(bars(d, 'Cómo viene este mes')))];
    r['correo por casilla'] = [mail, at('correo', (d) => sum(row(d, 2)))];
    r['correo, pocas casillas'] = [mail, at('correo-pocas', (d) => sum([...d.querySelectorAll('.mbs>span:first-child b')].map((b) => num(b.textContent))))];
    r['chats por canal'] = [chats, at('rs', (d) => sum(bars(d, 'Por dónde escriben')))];
    r['chats resueltos y abiertos'] = [chats, at('rs', (d) => sum(bars(d, 'Quién los resolvió')))];
    r['chats abiertos por carpeta'] = [at('rs', (d) => kpi(d, 'Chats abiertos')), at('carpetas', (d) => sum(bars(d, 'Chats abiertos')))];
    r['conversaciones por persona'] = [talks, at('rv', (d) => sum(bars(d, 'Quién lo usa más')))];
    r['gasto por app'] = [money, at('consumo', (d) => sum(bars(d, 'Por app')))];
    r['gasto por modelo'] = [money, at('consumo', (d) => sum(bars(d, 'Por modelo')))];
    r['gasto más lo que queda'] = [50, money + at('consumo', (d) => kpi(d, 'Quedan'))];
    r['costo por conversación'] = [+(money / talks).toFixed(2), at('consumo', (d) => kpi(d, 'Por conversación'))];
    r['personas por conjunto'] = [at('usuarios', (d) => d.querySelectorAll('tbody tr').length), at('permisos', (d) => sum(row(d, 3)))];
    return r;
  });
  for (const [k, [a, b]] of Object.entries(N)) if (a !== b) add('números que cierran', `${k}: ${a} y ${b}`);
  console.log(`${Object.keys(N).length} totales cruzados entre pantallas`);
  await browser.close();
  console.log(`${screens} pantallas (3 tamaños), ${texts} textos medidos`);
  const names = Object.keys(fails);
  for (const n of names) console.log(`FALLA ${n} (${fails[n].size})\n  ` + [...fails[n]].slice(0, 8).join('\n  '));
  if (!names.length) console.log('Todas las reglas se cumplen');
  process.exit(names.length ? 1 : 0);
})();
