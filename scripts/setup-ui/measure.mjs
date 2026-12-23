// Measurement of one already loaded screen against design/setup-combinado/reglas.md. The CLI and the
// tests call `measureScreen`, so what the tests prove is what runs against the app.
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

export const { chromium } = createRequire(path.join(REPO, 'apps/web/package.json'))('playwright');

export const VIEWPORTS = [
  { width: 1440, height: 900 },
  { width: 1280, height: 800 },
  { width: 390, height: 844 },
];

export const RULES = [
  'letra', 'interlineado', 'grosor', 'largo de renglón', 'contraste', 'área de toque', 'espacios de 4',
  'un solo título', 'orden de títulos', 'un bloque azul', 'nada fuera de la pantalla', 'sin desborde',
  'palabra entera', 'texto de ayuda entero', 'tabla por defecto', 'cajas marcadas', 'margen interno',
  'títulos alineados', 'interruptor visible', 'opción visible', 'color de la paleta', 'filas parejas',
  'ventana con título', 'ventana con descripción', 'ventana con cierre', 'ventana entera en pantalla',
];

/**
 * Colour tokens as the app declares them in its CSS. Only these files count: the default Tailwind
 * colours are not part of the palette even when the built stylesheet carries them.
 */
export function appColorTokens(root = path.join(REPO, 'apps/web/src')) {
  const values = new Set();
  for (const entry of readdirSync(root, { recursive: true })) {
    if (!String(entry).endsWith('.css')) continue;
    const css = readFileSync(path.join(root, String(entry)), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    for (const [, name, value] of css.matchAll(/(--(?:color-|palette-|text-main|background|foreground)[\w-]*)\s*:\s*([^;{}]+);/g)) {
      values.add(value.trim());
      values.add(`var(${name})`);
    }
  }
  return [...values];
}

/** Measures the current screen. Returns `{ violations: [{ rule, what }], texts, marked }`. */
export async function measureScreen(page, { tokens }) {
  const phone = (page.viewportSize()?.width ?? 1280) < 500;
  await page.evaluate(() => document.fonts.ready);
  return page.evaluate(inPage, { tokens, phone });
}

// Runs inside the browser: it cannot use anything from this module.
function inPage({ tokens, phone }) {
  const SCALE = { 12: 16, 14: 20, 16: 24, 20: 28, 24: 32, 30: 36 };
  const violations = [];
  const bad = (rule, what) => violations.push({ rule, what });
  const css = (e, pseudo) => getComputedStyle(e, pseudo);
  const px = (v) => parseFloat(v) || 0;
  const rect = (e) => e.getBoundingClientRect();
  const clip = (s) => (s ?? '').trim().replace(/\s+/g, ' ').slice(0, 32);
  const name = (e) => {
    const label = e.getAttribute('aria-label') || clip(e.textContent) || e.labels?.[0]?.textContent || e.getAttribute('placeholder') || e.getAttribute('type') || '';
    return `<${e.tagName.toLowerCase()}> «${clip(label)}»`;
  };

  const canvas = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  const colorCache = new Map();
  const rgba = (color) => {
    if (!colorCache.has(color)) {
      canvas.clearRect(0, 0, 1, 1);
      canvas.fillStyle = '#000';
      canvas.fillStyle = color;
      canvas.fillRect(0, 0, 1, 1);
      const d = canvas.getImageData(0, 0, 1, 1).data;
      colorCache.set(color, [d[0], d[1], d[2], d[3] / 255]);
    }
    return colorCache.get(color);
  };
  const hex = (c) => '#' + c.slice(0, 3).map((x) => x.toString(16).padStart(2, '0')).join('').toUpperCase();

  const main = document.querySelector('main') ?? document.body;
  // The Setup shell lives inside <main>: its side menu and phone sub-bar are not page content.
  const shell = main.querySelector('[data-tone]');
  const content = shell?.lastElementChild ?? main;
  const shown = (e) => e.checkVisibility({ visibilityProperty: true }) && rect(e).width > 0;
  // Visually hidden text (screen readers only) is not seen, so no visual rule applies to it.
  const hiddenForSight = (e) => {
    for (let a = e; a; a = a.parentElement) {
      const s = css(a);
      if ((s.position === 'absolute' || s.position === 'fixed') && a.offsetWidth <= 1 && a.offsetHeight <= 1) return true;
      if (s.clipPath === 'inset(50%)') return true;
    }
    return false;
  };
  const opacity = (e) => {
    let o = 1;
    for (let a = e; a; a = a.parentElement) o *= Number(css(a).opacity);
    return o;
  };
  const seen = (e) => shown(e) && opacity(e) > 0 && !hiddenForSight(e);

  const dialogs = [...document.querySelectorAll('[role=dialog],[role=alertdialog]')].filter(
    (d) => shown(d) && !d.closest('header, aside'),
  );
  // With a window open the page behind it is covered: only the window is measured for layout.
  const roots = dialogs.length ? dialogs : [content];
  const query = (selector) => roots.flatMap((r) => [...(r.matches(selector) ? [r] : []), ...r.querySelectorAll(selector)]);
  const all = query('*').filter((e) => !e.parentElement?.closest('svg') && seen(e));

  const textNodes = (e) => [...e.childNodes].filter((n) => n.nodeType === 3 && n.textContent.trim());
  const textInput = (e) =>
    e.matches('select, textarea, input:not([type=checkbox],[type=radio],[type=range],[type=hidden],[type=file],[type=color])');
  const texts = all.filter((e) => !e.closest('svg') && e.tagName !== 'OPTION' && (textNodes(e).length || textInput(e)));

  const backgrounds = (e) => {
    const layers = [];
    let gradient = [];
    for (let a = e; a; a = a.parentElement) {
      const s = css(a);
      // A gradient with its own size is a drawing (the arrow of a select), not the background of the text.
      if (s.backgroundImage.includes('gradient') && /^(auto|cover)/.test(s.backgroundSize)) {
        gradient = (s.backgroundImage.match(/(?:rgba?|oklab|oklch|color)\([^()]*\)/g) ?? []).map(rgba).filter((c) => c[3] === 1);
        if (gradient.length) break;
      }
      const c = rgba(s.backgroundColor);
      if (c[3] > 0) layers.push(c);
      if (c[3] === 1) break;
    }
    const over = (base, c) => base.map((v, i) => v * (1 - c[3]) + c[i] * c[3]);
    return (gradient.length ? gradient : [[255, 255, 255]]).map((base) => [...layers].reverse().reduce(over, base.slice(0, 3)));
  };
  const luminance = (c) => {
    const [r, g, b] = c.map((v) => {
      v /= 255;
      return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const ratio = (a, b) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);

  for (const e of texts) {
    const s = css(e);
    const size = px(s.fontSize);
    if (!SCALE[size]) bad('letra', `${size}px ${name(e)}`);
    else if (!(Math.abs(parseFloat(s.lineHeight) - SCALE[size]) <= 0.5)) bad('interlineado', `${size}/${s.lineHeight} ${name(e)}`);
    if (!['400', '600', '700'].includes(s.fontWeight)) bad('grosor', `${s.fontWeight} ${name(e)}`);
    // WCAG 1.4.3 exempts the text of inactive controls.
    if (e.closest(':disabled, [aria-disabled=true]')) continue;
    const placeholder = e.matches('input, textarea') && !e.value && e.placeholder;
    if (e.matches('input, textarea') && !e.value && !e.placeholder) continue;
    const fg = rgba(placeholder ? css(e, '::placeholder').color : s.color);
    const alpha = fg[3] * opacity(e);
    const worst = Math.min(
      ...backgrounds(e).map((bg) => ratio(luminance(bg.map((v, i) => v * (1 - alpha) + fg[i] * alpha)), luminance(bg))),
    );
    if (worst < 4.5) bad('contraste', `${worst.toFixed(2)}:1 ${name(e)}`);
  }

  // Characters per rendered line, counted per block so inline <b>/<a> add to the same line.
  const blocks = new Map();
  for (const e of texts) {
    let block = e;
    while (['inline', 'contents'].includes(css(block).display) && block.parentElement) block = block.parentElement;
    for (const n of textNodes(e)) {
      if (!blocks.has(block)) blocks.set(block, []);
      blocks.get(block).push(n);
    }
  }
  const range = document.createRange();
  for (const [block, nodes] of blocks) {
    if (block.textContent.trim().length <= 75) continue;
    const box = rect(block);
    const clips = css(block).overflowX !== 'visible';
    const lines = [];
    for (const n of nodes) {
      for (let i = 0; i < n.length; i++) {
        range.setStart(n, i);
        range.setEnd(n, i + 1);
        const c = range.getClientRects()[0];
        if (!c || !c.width || (clips && c.left >= box.right)) continue;
        const middle = c.top + c.height / 2;
        const line = lines.find((l) => Math.abs(l.middle - middle) < c.height / 2);
        if (line) line.chars++;
        else lines.push({ middle, chars: 1 });
      }
    }
    const longest = Math.max(0, ...lines.map((l) => l.chars));
    if (longest > 75) bad('largo de renglón', `${longest} caracteres ${name(block)}`);
  }

  // Whole words.
  for (const e of texts) {
    for (const n of textNodes(e)) {
      for (const m of n.textContent.matchAll(/\S+/g)) {
        if (/[-/]/.test(m[0])) continue;
        range.setStart(n, m.index);
        range.setEnd(n, m.index + m[0].length);
        if (new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size > 1) bad('palabra entera', `«${clip(m[0])}» en ${name(e)}`);
      }
    }
  }

  // Placeholders.
  for (const e of query('input[placeholder], textarea[placeholder]').filter(seen)) {
    if (!e.placeholder) continue;
    const s = css(e);
    canvas.font = `${s.fontWeight} ${s.fontSize} ${s.fontFamily}`;
    const width = canvas.measureText(e.placeholder).width;
    const room = e.clientWidth - px(s.paddingLeft) - px(s.paddingRight);
    const cut = e.tagName === 'INPUT'
      ? width > room + 0.5
      : Math.ceil(width / room) * px(s.lineHeight) > e.clientHeight - px(s.paddingTop) - px(s.paddingBottom) + 0.5;
    if (cut) bad('texto de ayuda entero', `«${clip(e.placeholder)}»`);
  }

  // Palette.
  const hosts = [document.documentElement, main, ...document.querySelectorAll('[data-tone], [data-accent]'), ...dialogs];
  const palette = [];
  for (const host of hosts) {
    const sentinel = document.createElement('div');
    sentinel.style.color = 'rgb(1, 2, 3)';
    const probe = document.createElement('div');
    sentinel.append(probe);
    (host === document.documentElement ? document.body : host).append(sentinel);
    for (const value of tokens) {
      probe.style.color = '';
      probe.style.color = value;
      const computed = css(probe).color;
      // An undefined var() inherits the sentinel: it is not a token value.
      if (probe.style.color && computed !== 'rgb(1, 2, 3)') palette.push(rgba(computed));
    }
    sentinel.remove();
  }
  const inPalette = (c) => palette.some((p) => [0, 1, 2].every((i) => Math.abs(p[i] - c[i]) <= 2));
  for (const e of all) {
    if (e.closest('svg')) continue;
    // Native checkboxes and radios are painted by the browser, not by the app.
    if (e.matches('input[type=checkbox], input[type=radio]') && css(e).appearance !== 'none') continue;
    const s = css(e);
    const used = [s.backgroundColor];
    if (texts.includes(e)) used.push(s.color);
    for (const side of ['Top', 'Right', 'Bottom', 'Left']) {
      if (px(s[`border${side}Width`]) && s[`border${side}Style`] !== 'none') used.push(s[`border${side}Color`]);
    }
    for (const u of used) {
      const c = rgba(u);
      // Translucent layers are tints of whatever is behind them.
      if (c[3] === 1 && !inPalette(c)) bad('color de la paleta', `${hex(c)} ${name(e)}`);
    }
  }

  // Spacing.
  for (const e of all) {
    if (e.closest('svg') || e.matches('input[type=checkbox], input[type=radio]')) continue;
    const s = css(e);
    const map = e.computedStyleMap();
    const props = ['padding-top', 'padding-right', 'padding-bottom', 'padding-left', 'margin-top', 'margin-right', 'margin-bottom', 'margin-left', 'row-gap', 'column-gap'];
    for (const prop of props) {
      // `auto` and percentages are layout results, not a chosen space.
      if (prop.startsWith('margin') && /auto|%/.test(String(map.get(prop)))) continue;
      const v = Math.abs(px(s.getPropertyValue(prop)));
      const off = Math.min(v % 4, 4 - (v % 4));
      // Up to 2 px are border compensations, as in the prototype check.
      if (v > 2 && off > 0.1) bad('espacios de 4', `${prop} ${+v.toFixed(2)} ${name(e)}`);
    }
  }

  // Headings. A screen-reader-only h1 still counts.
  const headings = [...content.querySelectorAll('h1,h2,h3,h4,h5,h6')].filter(shown);
  const levels = headings.map((h) => Number(h.tagName[1]));
  if (levels.filter((x) => x === 1).length !== 1 || levels[0] !== 1) bad('un solo título', `niveles: ${levels.join(',') || 'ninguno'}`);
  levels.forEach((level, i) => {
    if (i && level - levels[i - 1] > 1) bad('orden de títulos', `h${levels[i - 1]} → h${level} ${name(headings[i])}`);
  });

  const navy = query('[data-setup-panel="navy"]').filter(seen);
  if (navy.length > 1) bad('un bloque azul', `${navy.length} bloques azules`);

  // Screen edges. A wide DataTable scrolls on purpose (DESIGN.md), so what is inside it is reachable.
  const scrollsInTable = (e) => {
    for (let a = e.parentElement; a && a.closest('[data-overflow-left]'); a = a.parentElement) {
      if (/auto|scroll/.test(css(a).overflowX) && a.scrollWidth > a.clientWidth) return true;
    }
    return false;
  };
  for (const e of new Set([...texts, ...query('button, a[href], input, select, textarea').filter(seen)])) {
    const b = rect(e);
    if ((b.right > innerWidth + 1 || b.left < -1) && !scrollsInTable(e)) bad('nada fuera de la pantalla', name(e));
  }
  const width = document.documentElement.scrollWidth;
  if (width > innerWidth) bad('sin desborde', `ancho ${width} en ${innerWidth}`);

  for (const table of query('table').filter(shown)) {
    if (!hiddenForSight(table) && !table.closest('[data-overflow-left]')) {
      bad('tabla por defecto', `<table> «${clip(table.getAttribute('aria-label') || table.textContent)}»`);
    }
  }

  // Inner margin of boxes.
  const boxSelector = '[data-setup-box], [data-setup-panel="navy"]';
  const boxes = query(boxSelector).filter(seen);
  if (!dialogs.length && !content.querySelector('[data-setup-box]')) bad('cajas marcadas', 'ningún [data-setup-box]: no se midió ninguna caja');
  const drawn = (e) => {
    const s = css(e);
    return rgba(s.backgroundColor)[3] > 0 || (px(s.borderLeftWidth) > 0 && s.borderLeftStyle !== 'none');
  };
  for (const box of boxes) {
    // A centred notice has no left edge to line up.
    if (css(box).textAlign === 'center') continue;
    const outer = rect(box);
    const inner = outer.left + px(css(box).borderLeftWidth);
    const xs = [];
    for (const e of box.querySelectorAll('*')) {
      if (e.parentElement.closest('svg') || !seen(e)) continue;
      const b = rect(e);
      // Full-width bands (a table header, a footer) are edge to edge: their content counts, not them.
      if (e.matches('svg, img, input, select, textarea') || (drawn(e) && b.width < outer.width - 2)) xs.push(b.left);
      for (const n of textNodes(e)) {
        if (e.tagName === 'OPTION' || e.tagName === 'TEXTAREA') continue;
        range.selectNodeContents(n);
        xs.push(range.getBoundingClientRect().left);
      }
    }
    for (const n of textNodes(box)) {
      range.selectNodeContents(n);
      xs.push(range.getBoundingClientRect().left);
    }
    const inside = xs.filter((x) => x > outer.left - 4);
    if (!inside.length) continue;
    const margin = Math.min(...inside) - inner;
    const isNavy = box.matches('[data-setup-panel="navy"]');
    const want = isNavy ? (phone ? 20 : 28) : phone ? 16 : 20;
    if (Math.abs(margin - want) > 2) bad('margen interno', `${Math.round(margin)} en vez de ${want}: ${isNavy ? 'bloque azul' : 'caja'} «${clip(box.textContent)}»`);
  }

  // Section titles outside any box, in the main column, start where the page title starts.
  const h1 = content.querySelector('h1');
  if (!dialogs.length && h1 && seen(h1)) {
    const textLeft = (e) => {
      range.selectNodeContents(e);
      return range.getBoundingClientRect().left;
    };
    const boxed = (e) => {
      for (let a = e; a && a !== content; a = a.parentElement) if (a.matches(boxSelector) || drawn(a)) return true;
      return false;
    };
    const start = textLeft(h1);
    const half = rect(content).left + rect(content).width / 2;
    for (const h2 of headings.filter((h) => h.tagName === 'H2' && seen(h) && !boxed(h))) {
      const left = textLeft(h2);
      // A title that starts past the middle belongs to a right-hand column.
      if (left < half && Math.abs(left - start) > 1) bad('títulos alineados', `${Math.round(left - start)}px ${name(h2)}`);
    }
  }

  // Switches and radios are drawn, and inside their row.
  const painted = (e) => {
    const b = rect(e);
    return shown(e) && opacity(e) > 0 && b.width >= 12 && b.height >= 12 && (drawn(e) || (e.matches('input') && css(e).appearance !== 'none'));
  };
  const withinRow = (e) => {
    const row = e.closest('tr, li') ?? e.parentElement;
    const a = rect(e);
    const b = rect(row);
    return a.top >= b.top - 1 && a.bottom <= b.bottom + 1 && a.left >= b.left - 1 && a.right <= b.right + 1;
  };
  for (const e of query('[role=switch]').filter((x) => shown(x) && !hiddenForSight(x))) {
    if (![e, ...e.querySelectorAll('*')].some(painted) || !withinRow(e)) bad('interruptor visible', name(e));
  }
  for (const e of query('input[type=radio]:not([role=switch]), [role=radio]')) {
    const label = e.closest('label') ?? e.labels?.[0] ?? e;
    if (!shown(label) || hiddenForSight(label)) continue;
    const circle = (x) => painted(x) && (x === e && e.matches('input') && css(x).appearance !== 'none' ? true : px(css(x).borderTopLeftRadius) >= rect(x).width / 2 - 1 || css(x).borderTopLeftRadius === '50%');
    if (![e, ...label.querySelectorAll('*')].some(circle)) bad('opción visible', name(label));
  }

  // Boxes of one row have the same height.
  for (const group of query('[data-setup-row]').filter(shown)) {
    const items = [...group.children].filter(seen).map((child) => {
      // A wrapper around a single box stretches even when the box does not: measure the box.
      const only = child.children.length === 1 && child.firstElementChild.matches(boxSelector);
      return rect(only ? child.firstElementChild : child);
    });
    const rows = [];
    for (const b of items) {
      const row = rows.find((r) => Math.abs(r.top - b.top) <= 1);
      if (row) row.heights.push(b.height);
      else rows.push({ top: b.top, heights: [b.height] });
    }
    for (const { heights } of rows) {
      if (Math.max(...heights) - Math.min(...heights) > 1) bad('filas parejas', `alturas ${heights.map(Math.round).join(' y ')} «${clip(group.textContent)}»`);
    }
  }

  // Windows.
  for (const dialog of dialogs) {
    const byId = (attr) => (dialog.getAttribute(attr) ?? '').split(' ').map((id) => document.getElementById(id)?.textContent ?? '').join(' ').trim();
    const heading = dialog.querySelector('h1,h2,h3');
    const title = byId('aria-labelledby') || dialog.getAttribute('aria-label') || heading?.textContent.trim();
    if (!title) bad('ventana con título', name(dialog));
    if (!byId('aria-describedby')) bad('ventana con descripción', `«${clip(title)}»`);
    const close = [...dialog.querySelectorAll('button')].some((b) => seen(b) && /^cerrar/i.test((b.getAttribute('aria-label') || b.textContent).trim()));
    if (!close) bad('ventana con cierre', `«${clip(title)}»`);
    // The panel is the outermost painted ancestor of the title; the dialog node may be the overlay.
    let panel = dialog;
    for (let a = heading; a && a !== dialog; a = a.parentElement) if (rgba(css(a).backgroundColor)[3] === 1) panel = a;
    const b = rect(panel);
    if (b.top < -0.5 || b.left < -0.5 || b.bottom > innerHeight + 1 || b.right > innerWidth + 1) bad('ventana entera en pantalla', `${Math.round(b.width)}×${Math.round(b.height)} «${clip(title)}»`);
    const long = [panel, ...panel.querySelectorAll('*')].some((e) => /auto|scroll/.test(css(e).overflowY) && e.scrollHeight > e.clientHeight + 1);
    if (phone && long && panel.querySelector('input, select, textarea') && (b.height < innerHeight - 1 || b.width < innerWidth - 1)) {
      bad('ventana entera en pantalla', `formulario largo que no ocupa todo el celular «${clip(title)}»`);
    }
  }

  // Touch area: probe the points at the edge of the minimum square around the centre.
  const min = phone ? 44 : 24;
  const targets = query('button, a[href], input:not([type=hidden]), select, textarea, summary, [role=button], [role=switch], [role=tab], [role=menuitem]')
    .filter((e) => shown(e));
  const scroll = [scrollX, scrollY];
  for (const control of targets) {
    const check = control.matches('input[type=checkbox], input[type=radio]');
    // A checkbox or radio inside its label, or visually hidden, is operated through the whole label.
    const hidden = hiddenForSight(control) || opacity(control) === 0;
    const label = check ? (control.closest('label') ?? (hidden ? control.labels?.[0] : null)) : null;
    const e = label ?? control;
    if (hidden && (!label || !seen(label))) continue;
    // WCAG 2.5.8 exempts a link inside a sentence.
    if (e.matches('a[href]') && css(e).display === 'inline' && textNodes(e.parentElement).length) continue;
    e.scrollIntoView({ block: 'center', inline: 'nearest' });
    const b = rect(e);
    const x = b.left + b.width / 2;
    const y = b.top + b.height / 2;
    const d = min / 2 - 1;
    const owners = [e, ...(check ? (control.labels ?? []) : [])];
    const hits = (dx, dy) => {
      const t = document.elementFromPoint(x + dx, y + dy);
      return t && owners.some((o) => o.contains(t));
    };
    const ok = css(e).pointerEvents === 'none'
      ? b.width >= min - 0.5 && b.height >= min - 0.5
      : hits(0, -d) && hits(0, d) && hits(-d, 0) && hits(d, 0);
    if (!ok) bad('área de toque', `${Math.round(b.width)}×${Math.round(b.height)} ${name(control)}`);
  }
  scrollTo(...scroll);

  const count = (selector) => query(selector).filter(shown).length;
  const marked = { boxes: count('[data-setup-box]'), panels: navy.length, rows: count('[data-setup-row]') };
  return { violations, texts: texts.length, marked };
}
