// Every window that creates or edits a record, the windows of an action and those of Arconte, at
// three sizes: content against view, scrolls inside, horizontal overflow, targets and first focus.
// Screenshots in live/s/. Run custom.py first for the custom object.
const fs = require('fs');
const L = require('./lib.cjs');

const SIZES = [
  { width: 1280, height: 720 },
  { width: 1024, height: 768 },
  { width: 390, height: 844 },
];
const ONLY = process.argv[2];

async function measure(p, name, size) {
  const found = await p.evaluate(() => {
    const dialogs = [...document.querySelectorAll('[role=dialog][aria-modal=true]')];
    const d = dialogs.at(-1);
    if (!d) return null;
    const panel = d.querySelector('[data-testid=modal-shell-panel]');
    const body = d.querySelector('[data-testid=modal-shell-body]');
    const inside = [...body.querySelectorAll('*')].filter((e) => e.getClientRects().length);
    const scrolls = (axis) =>
      inside
        .filter((e) => {
          const s = getComputedStyle(e);
          if (e.tagName === 'TEXTAREA' || e.classList.contains('truncate')) return false;
          return axis === 'y'
            ? e.scrollHeight > e.clientHeight + 2 && /auto|scroll/.test(s.overflowY)
            : e.scrollWidth > e.clientWidth + 2 && /auto|scroll/.test(s.overflowX);
        })
        .map((e) => e.tagName.toLowerCase() + '.' + String(e.className).slice(0, 30));
    const min = innerWidth < 640 ? 44 : 24;
    const small = [...panel.querySelectorAll('button, a[href], input:not([type=hidden]):not([type=file]):not([type=radio]), select, textarea, summary')]
      .filter((e) => e.getClientRects().length && !e.closest('.sr-only') && !e.classList.contains('sr-only'))
      .map((e) => ({ e, r: e.getBoundingClientRect() }))
      .filter(({ r }) => r.height < min - 0.5 || r.width < min - 0.5)
      .map(({ e, r }) => `${(e.getAttribute('aria-label') || e.textContent || e.name || e.tagName).trim().slice(0, 24)} ${Math.round(r.width)}x${Math.round(r.height)}`);
    const rect = panel.getBoundingClientRect();
    const title = panel.querySelector('h2').getBoundingClientRect();
    const footer = panel.querySelector('[data-testid=modal-shell-footer]');
    const active = document.activeElement;
    return {
      title: panel.querySelector('h2').textContent,
      panel: `${Math.round(rect.width)}x${Math.round(rect.height)}`,
      body: `${body.scrollHeight} en ${body.clientHeight}`,
      wide: body.scrollWidth > body.clientWidth + 1 ? body.scrollWidth - body.clientWidth : 0,
      nested: [...scrolls('y'), ...scrolls('x')],
      inSight: title.top >= 0 && (!footer || footer.getBoundingClientRect().bottom <= innerHeight + 0.5),
      small,
      focus: active ? `${active.tagName.toLowerCase()} ${active.getAttribute('aria-label') || active.id || active.textContent.trim().slice(0, 20)}` : null,
    };
  });
  const label = `${name}@${size.width}`;
  console.log(label.padEnd(30), JSON.stringify(found));
  await p.screenshot({ path: `live/s/mod_${name}_${size.width}.png` });
}

async function open(p, url, size) {
  await L.open(p, url, size.width);
  await p.setViewportSize(size);
  await p.waitForTimeout(400);
}

async function press(p, locator) {
  await locator.first().click();
  await p.locator('[data-testid=modal-shell-panel]').last().waitFor();
  await p.waitForTimeout(900);
}

async function addProducts(p, count) {
  const box = p.getByRole('combobox', { name: 'Agregar un producto' });
  for (let i = 0; i < count; i += 1) {
    await box.click();
    await p.locator('[role=option]').nth(i).click();
  }
}

(async () => {
  const { b, p } = await L.start();
  const first = async (list, size) => {
    await open(p, `/sellium/${list}`, size);
    return p.$eval(`a[href^="/sellium/${list}/"]`, (e) => e.getAttribute('href'));
  };
  const step = async (name, size, run) => {
    if (ONLY && !name.includes(ONLY)) return;
    try {
      await run();
      await measure(p, name, size);
    } catch (e) {
      console.log(`${name}@${size.width}`, 'ERROR', e.message.split('\n')[0]);
    }
  };
  for (const size of SIZES) {
    for (const list of ['orders', 'products', 'customers', 'categories', 'vehiculos']) {
      await step(`nuevo_${list}`, size, async () => {
        await open(p, `/sellium/${list}`, size);
        await press(p, p.locator('[data-testid=create-entity-button]'));
        if (list === 'orders') await addProducts(p, 2);
      });
      if (list === 'orders' || list === 'customers' || list === 'products') {
        await step(`masdatos_${list}`, size, async () => {
          await open(p, `/sellium/${list}`, size);
          await press(p, p.locator('[data-testid=create-entity-button]'));
          await p.locator('[data-testid=modal-shell-panel] summary').click();
        });
      }
      await step(`editar_${list}`, size, async () => {
        if (list === 'vehiculos') {
          await open(p, `/sellium/${list}`, size);
          await p.locator('[data-testid^=entity-actions], [aria-label^="Acciones"]').first().click();
          await press(p, p.getByRole('menuitem', { name: 'Editar' }));
        } else {
          await open(p, await first(list, size), size);
          await press(p, p.locator('[data-testid=entity-detail-edit]'));
        }
      });
    }
    await step('salir', size, async () => {
      await open(p, '/sellium/customers', size);
      await press(p, p.locator('[data-testid=create-entity-button]'));
      await p.keyboard.type('Ana');
      await p.keyboard.press('Escape');
      await p.waitForTimeout(500);
    });
    await step('ajustar_stock', size, async () => {
      await open(p, await first('products', size), size);
      await press(p, p.locator('[data-testid=adjust-stock]'));
    });
    await step('agregar_producto', size, async () => {
      await open(p, '/sellium/orders', size);
      const drafts = await p.$$eval('a[href^="/sellium/orders/"]', (l) => l.map((e) => e.getAttribute('href')));
      for (const href of drafts) {
        await open(p, href, size);
        if (await p.locator('[data-testid=related-list-create][aria-label="Agregar producto a este pedido"]').count()) break;
      }
      await press(p, p.locator('[aria-label="Agregar producto a este pedido"]'));
    });
    await step('cancelar_pedido', size, async () => {
      // The window of the step before is closed by opening the order again.
      await open(p, await first('orders', size), size);
      await press(p, p.getByRole('button', { name: 'Cancelar pedido' }));
    });
    await step('quitar_foto', size, async () => {
      await open(p, await first('products', size), size);
      await press(p, p.getByRole('button', { name: 'Quitar la foto 1' }));
    });
    await step('eliminar_registro', size, async () => {
      await open(p, await first('customers', size), size);
      await p.locator('[aria-label^="Acciones"], [aria-label^="Más acciones"]').first().click();
      await press(p, p.getByRole('menuitem', { name: 'Eliminar' }));
    });
    await step('contactos_bloqueados', size, async () => {
      await open(p, '/sellium/chat-console', size);
      await press(p, p.getByRole('button', { name: /bloqueados/i }));
    });
    await step('fotos_tras_crear', size, async () => {
      await open(p, '/sellium/products', size);
      await press(p, p.locator('[data-testid=create-entity-button]'));
      await p.getByLabel('Nombre').fill(`Prueba de fotos ${size.width}`);
      await p.locator('[data-testid=entity-form-submit]').click();
      await p.getByRole('dialog', { name: /Fotos/ }).waitFor();
      await p.waitForTimeout(2000);
    });
    // Arconte: the documents seeded by seed_demo.py, one per case.
    const docs = fs.existsSync('ids.json') ? JSON.parse(fs.readFileSync('ids.json')) : {};
    for (const [action, button] of [['anular', 'Anular documento'], ['eliminar', 'Eliminar']]) {
      await step(`arconte_${action}`, size, async () => {
        await open(p, '/arconte/documentos', size);
        const hrefs = await p.$$eval('a[href^="/arconte/documentos/"]', (l) => l.map((e) => e.getAttribute('href')));
        for (const href of [...new Set([...Object.values(docs).map((id) => `/arconte/documentos/${id}`), ...hrefs])]) {
          await open(p, href, size);
          const found = p.getByRole('button', { name: new RegExp(`^${button}`) });
          if (await found.count()) {
            await press(p, found);
            return;
          }
        }
        throw new Error(`no document offers ${button}`);
      });
    }
  }
  await b.close();
})().catch((e) => console.log(e.message.slice(0, 400)));
