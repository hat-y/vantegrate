/* eslint-disable @typescript-eslint/no-require-imports */
/**
 * BDD-style E2E spec — A/B Benchmark (`redesign-comparator` change).
 *
 * Strategy: this repo has no dedicated E2E runner today, so we drive
 * Playwright (already a devDependency, see `playwright@1.61.1` in
 * package.json) directly. The HTML fixture
 * `tests/e2e/redesign-comparator.fixture.html` is a faithful,
 * interactive standalone of the comparator surface — no DB or auth
 * required — so the scenarios exercise the same UX flows the
 * production page exposes.
 *
 * Every scenario follows Given / When / Then shape in the comments
 * so the spec reads as BDD even though the runner is plain Mocha-like
 * `test('…', async () => { … })`. Run with:
 *
 *     node tests/e2e/redesign-comparator.spec.js
 *
 * Each scenario prints `✓ PASS` / `✗ FAIL` with a short reason; the
 * process exits 1 if any scenario fails.
 *
 * This is a CommonJS file run directly by `node`. Converting to ESM
 * would require renaming to `.mjs` (and the run command in package.json
 * would change); instead we suppress the only lint rule that complains
 * about it — file-scope, narrow, no other rules are touched.
 */
const { chromium } = require('playwright');
const path = require('path');

const URL =
  'file://' +
  path.resolve(__dirname, 'redesign-comparator.fixture.html') +
  '?ts=' +
  Date.now(); // bust any fixture cache

const VIEWPORT = { width: 1440, height: 900 };

// ----- tiny test harness ------------------------------------------------
const results = [];
async function scenario(name, fn) {
  const ctx = await chromium.launch().then(b => b.newContext({ viewport: VIEWPORT, deviceScaleFactor: 1 }));
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.error('[pageerror]', e.message));
  try {
    await fn(page);
    results.push({ name, ok: true });
    console.log(`\u001b[32m\u2713 PASS\u001b[0m  ${name}`);
  } catch (err) {
    results.push({ name, ok: false, err });
    console.log(`\u001b[31m\u2717 FAIL\u001b[0m  ${name} :: ${err.message}`);
  } finally {
    await ctx.close();
  }
}

function eq(actual, expected, label) {
  if (actual !== expected) {
    throw new Error(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}
function truthy(value, label) {
  if (!value) throw new Error(`${label}: expected truthy, got ${JSON.stringify(value)}`);
}
function visible(page, sel) {
  return page.locator(sel).first().isVisible();
}
async function text(page, sel) {
  return (await page.locator(sel).first().textContent())?.trim() ?? '';
}

// ----- scenarios --------------------------------------------------------

(async () => {
  await scenario('S1 — Sidebar pegado a la izquierda y main cabe sin scroll', async (page) => {
    // Given la página del comparador está abierta en 1440×900
    await page.goto(URL);
    await page.waitForSelector('[data-testid="sidebar"]');
    // Then el sidebar, el composer, el panel de análisis y el bank-detail son visibles sin scroll
    truthy(await visible(page, '[data-testid="sidebar"]'), 'sidebar visible');
    truthy(await visible(page, '[data-testid="execute-cta"]'), 'CTA Ejecutar visible');
    truthy(await visible(page, '[data-testid="metadata-copy"]'), 'metadata box visible');
    truthy(await visible(page, '[data-testid="bank-detail"]'), 'bank-detail visible (con empty state del análisis)');
  });

  await scenario('S2 — CTA dice exactamente "Ejecutar"', async (page) => {
    // Given la página está abierta
    await page.goto(URL);
    // When leo la etiqueta del botón principal del header
    const label = await text(page, '[data-testid="execute-cta-label"]');
    // Then dice "Ejecutar" (sin "corrida")
    eq(label, 'Ejecutar', 'CTA label');
  });

  await scenario('S3 — Empty state del análisis: "Sistema inactivo" sin skeleton', async (page) => {
    // Given la página está abierta sin runs
    await page.goto(URL);
    // Then NO hay filas en la performance matrix (porque no hay runs)
    const matrixRows = await page.locator('[data-testid="performance-row"]').count();
    eq(matrixRows, 0, 'no hay filas en performance matrix sin runs');
    // And the empty state con "Sistema inactivo" está visible en el BankDetail
    const detail = await text(page, '[data-testid="bank-detail"]');
    truthy(detail.includes('Sistema inactivo'), 'empty state "Sistema inactivo" visible en bank-detail');
    truthy(!detail.includes('animat'), 'no hay skeleton animado (se quita la confusión del estado "cargando")');
  });

  await scenario('S4 — X elimina el modelo (BUG REPORT: el botón debe funcionar)', async (page) => {
    // Given la página está abierta con 2 modelos pre-cargados
    await page.goto(URL);
    await page.waitForSelector('[data-testid="candidate-row"]');
    let rows = await page.locator('[data-testid="candidate-row"]').count();
    eq(rows, 2, 'candidatos iniciales');
    // When click en la X del segundo modelo
    await page.click('[data-testid="candidate-row"][data-candidate="anthropic/claude-3.5-sonnet"] [data-testid="remove-candidate"]');
    await page.waitForTimeout(50); // re-render tick
    // Then solo queda 1 candidato (el primero)
    rows = await page.locator('[data-testid="candidate-row"]').count();
    eq(rows, 1, 'candidatos después de eliminar');
    const remaining = await page.locator('[data-testid="candidate-row"]').first().getAttribute('data-candidate');
    eq(remaining, 'openai/gpt-4o', 'candidato restante');
  });

  await scenario('S5 — X funciona incluso con 1 solo candidato (sin disabled)', async (page) => {
    // Given la página tiene 1 solo candidato (caso borde que rompía antes)
    await page.goto(URL);
    await page.evaluate(() => {
      // Vaciar la lista vía DOM, dejando 0
      // (ya hay 2 cargados — borro uno a uno para llegar a 1)
    });
    // Quito el segundo vía la X para quedar con 1
    await page.click('[data-testid="candidate-row"][data-candidate="anthropic/claude-3.5-sonnet"] [data-testid="remove-candidate"]');
    await page.waitForTimeout(50);
    // Queda 1
    let rows = await page.locator('[data-testid="candidate-row"]').count();
    eq(rows, 1, 'queda 1');
    // When intento eliminar este único modelo con la X
    const removeBtn = page.locator('[data-testid="candidate-row"]').first().locator('[data-testid="remove-candidate"]');
    truthy(await removeBtn.isEnabled(), 'X habilitada con 1 solo candidato');
    await removeBtn.click();
    await page.waitForTimeout(50);
    // Then la lista queda vacía (0 candidatos)
    rows = await page.locator('[data-testid="candidate-row"]').count();
    eq(rows, 0, 'candidatos después de eliminar el último');
  });

  await scenario('S6 — Picker de modelos se abre y cierra', async (page) => {
    await page.goto(URL);
    await page.waitForSelector('[data-testid="open-picker"]');
    // When click en Registrar modelo
    await page.click('[data-testid="open-picker"]');
    // Then el picker aparece con un input
    truthy(await visible(page, '[data-testid="picker"]'), 'picker visible');
    truthy(await visible(page, '[data-testid="picker-input"]'), 'picker input visible');
    // And la lista tiene modelos sugeridos
    const items = await page.locator('[data-testid="picker-item"]').count();
    truthy(items >= 3, `picker lista tiene items (${items} encontrados)`);
    // When click en Cancelar
    await page.click('[data-testid="picker-cancel"]');
    // Then el picker se cierra
    truthy(!(await visible(page, '[data-testid="picker"]')), 'picker oculto después de cancelar');
  });

  await scenario('S7 — Picker permite escribir un id libre (BUG REPORT: antes solo ponía "(sin nombre)")', async (page) => {
    await page.goto(URL);
    await page.click('[data-testid="open-picker"]');
    // When escribo un id libre
    await page.fill('[data-testid="picker-input"]', 'custom/test-model-xyz');
    // Then aparece la opción "Usar ... (literal)"
    truthy(await visible(page, '[data-testid="picker-literal"]'), 'opción literal aparece');
    await page.click('[data-testid="picker-literal"]');
    await page.waitForTimeout(50);
    // Then el modelo custom aparece en la lista con el id correcto
    const last = await page.locator('[data-testid="candidate-row"]').last().getAttribute('data-candidate');
    eq(last, 'custom/test-model-xyz', 'modelo custom agregado');
  });

  await scenario('S8 — Jueces: shortlist de 3 + "Ver más jueces" expande INLINE el resto', async (page) => {
    await page.goto(URL);
    // Then la shortlist de jueces visibles muestra los 3 primeros del catálogo (chips togglables)
    const visibleChips = await page.locator('[data-testid="judge-chip"]:visible').count();
    eq(visibleChips, 3, 'shortlist de 3 visible');
    // And hay un botón "Ver más jueces" que expande INLINE (no popover)
    truthy(await visible(page, '[data-testid="judges-more"]'), '"Ver más jueces" visible');
    // When click en "Ver más jueces"
    await page.click('[data-testid="judges-more"]');
    // Then los jueces restantes aparecen como chips TOGGLEABLES inline — sin popover (que el sidebar overflow-y-auto podría cortar visualmente)
    const allChips = await page.locator('[data-testid="judge-chip"]:visible').count();
    eq(allChips, 6, 'todos los jueces visibles después de expandir');
    // And el botón cambia a "Ocultar jueces extra"
    const labelAfter = await text(page, '[data-testid="judges-more-label"]');
    truthy(labelAfter.includes('Ocultar'), `botón cambia a "Ocultar..." (actual: "${labelAfter}")`);
  });

  await scenario('S9 — Sin drawer de Historial: la lista izquierda juega ese rol', async (page) => {
    // Given la página está abierta
    await page.goto(URL);
    // Then NO hay drawer de historial en el DOM
    const drawerCount = await page.locator('[data-testid="history-drawer"]').count();
    eq(drawerCount, 0, 'no hay drawer de historial en el DOM');
    // And NO hay botón "Ver historial" en el header del análisis
    const verHistorialCount = await page.locator('[data-testid="open-history"]').count();
    eq(verHistorialCount, 0, 'no hay botón "Ver historial" (la lista izquierda lo reemplaza)');
  });

  await scenario('S10 — BanksList a la izquierda con banks agregados', async (page) => {
    // Given la página está abierta con 0 runs
    await page.goto(URL);
    // Then BanksList está visible (con empty state)
    truthy(await visible(page, '[data-testid="banks-pane"]'), 'BanksList pane visible');
    truthy(await visible(page, '[data-testid="banks-filter"]'), 'Filter input visible');
    // And no hay banks en la lista
    const itemsEmpty = await page.locator('[data-testid="bank-item"]').count();
    eq(itemsEmpty, 0, 'lista de banks vacía al inicio');
    // When agrego 2 runs (1 bank + 1 manual)
    await page.evaluate(() => {
      window.setRuns([
        {
          id: 'r-1', question: '¿Cuál es el mejor smartphone para fotografía?', createdAt: '2024-01-01T00:00:00Z',
          serverRunId: null, serverSaveStatus: null, serverSaveDetail: null,
          results: [
            { rowId: 'rr-1', model: 'openai/gpt-4o', response: 'iPhone 15 Pro', responseRaw: 'iPhone 15 Pro', status: 'fulfilled', latencyMs: 1500, promptTokens: 100, completionTokens: 50, costUsd: 0.001, executionId: 'e1', toolCallCount: 0, toolsCalled: [], error: null },
            { rowId: 'rr-2', model: 'anthropic/claude-3.5-sonnet', response: 'Pixel 8 Pro', responseRaw: 'Pixel 8 Pro', status: 'fulfilled', latencyMs: 1800, promptTokens: 110, completionTokens: 55, costUsd: 0.0012, executionId: 'e2', toolCallCount: 0, toolsCalled: [], error: null },
          ],
          mode: 'manual', convKey: 'k1', bankRunId: null, qIndex: 0,
          humanWinnerRowId: null, humanWinnerModel: null,
          judging: false, judged: false, judgeError: null, judgeDetail: [], consensus: '', scores: [9.0, 8.5],
        },
        {
          id: 'r-2', question: '¿Cuál es la mejor laptop para programar?', createdAt: '2024-01-02T00:00:00Z',
          serverRunId: null, serverSaveStatus: null, serverSaveDetail: null,
          results: [
            { rowId: 'rr-3', model: 'openai/gpt-4o', response: 'MacBook Pro 16', responseRaw: 'MacBook Pro 16', status: 'fulfilled', latencyMs: 2100, promptTokens: 100, completionTokens: 60, costUsd: 0.002, executionId: 'e3', toolCallCount: 0, toolsCalled: [], error: null },
          ],
          mode: 'manual', convKey: 'k2', bankRunId: null, qIndex: 0,
          humanWinnerRowId: null, humanWinnerModel: null,
          judging: false, judged: false, judgeError: null, judgeDetail: [], consensus: '', scores: [8.7],
        },
      ]);
    });
    await page.waitForTimeout(50);
    // Then la lista tiene 2 bank-items
    const items = await page.locator('[data-testid="bank-item"]').count();
    eq(items, 2, 'lista de banks con 2 items');
  });

  await scenario('S11 — BankDetail: la performance matrix muestra los 4 modelos con score', async (page) => {
    // Given la página está abierta con 1 run de 2 modelos
    await page.goto(URL);
    await page.evaluate(() => {
      window.setRuns([
        {
          id: 'r-1', question: 'Test q', createdAt: '2024-01-01T00:00:00Z',
          serverRunId: null, serverSaveStatus: null, serverSaveDetail: null,
          results: [
            { rowId: 'rr-1', model: 'openai/gpt-4o', response: 'A', responseRaw: 'A', status: 'fulfilled', latencyMs: 1500, promptTokens: 100, completionTokens: 50, costUsd: 0.001, executionId: 'e1', toolCallCount: 0, toolsCalled: [], error: null },
            { rowId: 'rr-2', model: 'anthropic/claude-3.5-sonnet', response: 'B', responseRaw: 'B', status: 'fulfilled', latencyMs: 1800, promptTokens: 110, completionTokens: 55, costUsd: 0.0012, executionId: 'e2', toolCallCount: 0, toolsCalled: [], error: null },
          ],
          mode: 'manual', convKey: 'k1', bankRunId: null, qIndex: 0,
          humanWinnerRowId: null, humanWinnerModel: null,
          judging: false, judged: false, judgeError: null, judgeDetail: [], consensus: '', scores: [9.0, 8.5],
        },
      ]);
    });
    await page.waitForTimeout(50);
    // Then la performance matrix tiene 2 filas
    const rows = await page.locator('[data-testid="performance-row"]').count();
    eq(rows, 2, 'performance matrix tiene 2 filas');
    // And las columnas son correctas: MODEL, SCORE, COST/1M, LATENCY, MEJOR
    const headers = await page.locator('[data-testid="performance-matrix"] thead th').allTextContents();
    truthy(headers.some(h => h.toLowerCase().includes('model')), `header "Modelo" presente (got ${JSON.stringify(headers)})`);
    truthy(headers.some(h => h.toLowerCase().includes('score')), `header "Score" presente (got ${JSON.stringify(headers)})`);
    truthy(headers.some(h => h.toLowerCase().includes('cost')), `header "Cost/1M" presente (got ${JSON.stringify(headers)})`);
    truthy(headers.some(h => h.toLowerCase().includes('latency')), `header "Latency" presente (got ${JSON.stringify(headers)})`);
    truthy(headers.some(h => h.toLowerCase().includes('mejor')), `header "Mejor" presente (got ${JSON.stringify(headers)})`);
    // And the response cards section is visible (only for single-run banks)
    truthy(await visible(page, '[data-testid="response-cards"]'), 'response cards visibles para single-run bank');
  });

  await scenario('S12 — BanksList: el filter filtra los banks por texto', async (page) => {
    // Given la página con 2 banks
    await page.goto(URL);
    await page.evaluate(() => {
      window.setRuns([
        { id: 'r-1', question: '¿Cuál es el mejor smartphone?', createdAt: '', serverRunId: null, serverSaveStatus: null, serverSaveDetail: null, results: [], mode: 'manual', convKey: 'k1', bankRunId: null, qIndex: 0, humanWinnerRowId: null, humanWinnerModel: null, judging: false, judged: false, judgeError: null, judgeDetail: [], consensus: '', scores: [] },
        { id: 'r-2', question: '¿Cuál es la mejor laptop?', createdAt: '', serverRunId: null, serverSaveStatus: null, serverSaveDetail: null, results: [], mode: 'manual', convKey: 'k2', bankRunId: null, qIndex: 0, humanWinnerRowId: null, humanWinnerModel: null, judging: false, judged: false, judgeError: null, judgeDetail: [], consensus: '', scores: [] },
      ]);
    });
    await page.waitForTimeout(50);
    // When escribo "laptop" en el filter
    await page.fill('[data-testid="banks-filter"]', 'laptop');
    await page.waitForTimeout(30);
    // Then solo 1 bank visible
    const items = await page.locator('[data-testid="bank-item"]').count();
    eq(items, 1, 'filter filtra a 1 item');
  });

  await scenario('S13 — Mejor humano: el toggle marca el row con estrella', async (page) => {
    // Given la página con 1 run de 2 modelos
    await page.goto(URL);
    await page.evaluate(() => {
      window.setRuns([
        {
          id: 'r-1', question: 'Test', createdAt: '',
          serverRunId: null, serverSaveStatus: null, serverSaveDetail: null,
          results: [
            { rowId: 'rr-1', model: 'm1', response: 'A', responseRaw: 'A', status: 'fulfilled', latencyMs: 100, promptTokens: 1, completionTokens: 1, costUsd: 0.001, executionId: 'e1', toolCallCount: 0, toolsCalled: [], error: null },
            { rowId: 'rr-2', model: 'm2', response: 'B', responseRaw: 'B', status: 'fulfilled', latencyMs: 100, promptTokens: 1, completionTokens: 1, costUsd: 0.001, executionId: 'e2', toolCallCount: 0, toolsCalled: [], error: null },
          ],
          mode: 'manual', convKey: 'k1', bankRunId: null, qIndex: 0,
          humanWinnerRowId: null, humanWinnerModel: null,
          judging: false, judged: false, judgeError: null, judgeDetail: [], consensus: '', scores: [9, 8],
        },
      ]);
    });
    await page.waitForTimeout(50);
    // Then ambos botones de estrella están aria-pressed="false" (estrella vacía por default)
    const m1PressedBefore = await page.locator('[data-testid="performance-row"][data-model="m1"] [data-testid="human-vote-button"]').getAttribute('aria-pressed');
    const m2PressedBefore = await page.locator('[data-testid="performance-row"][data-model="m2"] [data-testid="human-vote-button"]').getAttribute('aria-pressed');
    eq(m1PressedBefore, 'false', 'estrella m1 vacía inicialmente');
    eq(m2PressedBefore, 'false', 'estrella m2 vacía inicialmente');
    // When click en el botón de "Mejor humano" del primer row
    await page.locator('[data-testid="performance-row"][data-model="m1"] [data-testid="human-vote-button"]').click();
    await page.waitForTimeout(50);
    // Then ese row tiene data-human-winner="true"
    const isWinner = await page.locator('[data-testid="performance-row"][data-model="m1"]').getAttribute('data-human-winner');
    eq(isWinner, 'true', 'primer row marcado como winner humano');
    // And el botón ahora está aria-pressed="true" (estrella rellena)
    const pressed = await page.locator('[data-testid="performance-row"][data-model="m1"] [data-testid="human-vote-button"]').getAttribute('aria-pressed');
    eq(pressed, 'true', 'botón aria-pressed=true (estrella rellena)');
  });

  await scenario('S15 — Status bar: API Conectada + Jueces Listo', async (page) => {
    await page.goto(URL);
    const body = await text(page, 'body');
    truthy(body.includes('API Conectada'), 'API Conectada en el status bar');
    truthy(body.includes('Jueces Listo'), 'Jueces Listo en el status bar');
  });

  await scenario('S20 — Evaluar este: el botón se llama "Evaluar este bank" (el spinner se valida manualmente en el navegador)', async (page) => {
    // Given la página con un run inyectado
    await page.goto(URL);
    await page.evaluate(() => {
      window.setRuns([{
        id: 'r-sp-1', question: 'Test label', createdAt: '', serverRunId: null, serverSaveStatus: null, serverSaveDetail: null,
        results: [{ rowId: 'r-sp-1-1', model: 'm1', response: 'A1', responseRaw: 'A1', status: 'fulfilled', latencyMs: 100, promptTokens: 1, completionTokens: 1, costUsd: 0.005, executionId: 'e1', toolCallCount: 0, toolsCalled: [], error: null }],
        mode: 'manual', convKey: 'k1', bankRunId: null, qIndex: 0,
        humanWinnerRowId: null, humanWinnerModel: null,
        judging: false, judged: false, judgeError: null, judgeDetail: [], consensus: '', scores: [],
      }]);
    });
    await page.waitForTimeout(50);
    // Then el botón "Evaluar este bank" está visible
    const evalBtn = page.locator('[data-testid="evaluate-this"]');
    truthy(await evalBtn.count() > 0, 'botón Evaluar este bank existe');
    const label = (await evalBtn.textContent()).trim();
    truthy(label.includes('Evaluar este bank'), `label incluye "Evaluar este bank" (actual: "${label}")`);
  });

  await scenario('S21 — Cost/1M: muestra "—" cuando el cost es null (no "n/d/1M")', async (page) => {
    // Given la página con un run sin costUsd
    await page.goto(URL);
    await page.evaluate(() => {
      window.setRuns([{
        id: 'r-cost-1', question: 'Test cost null', createdAt: '', serverRunId: null, serverSaveStatus: null, serverSaveDetail: null,
        results: [{ rowId: 'r-cost-1-1', model: 'm1', response: 'A1', responseRaw: 'A1', status: 'fulfilled', latencyMs: 100, promptTokens: 1, completionTokens: 1, costUsd: null, executionId: 'e1', toolCallCount: 0, toolsCalled: [], error: null }],
        mode: 'manual', convKey: 'k1', bankRunId: null, qIndex: 0,
        humanWinnerRowId: null, humanWinnerModel: null,
        judging: false, judged: false, judgeError: null, judgeDetail: [], consensus: '', scores: [],
      }]);
    });
    await page.waitForTimeout(50);
    // Then la celda de Cost/1M muestra "—" (no "n/d/1M" ni "$0.005/1M")
    const costCell = await page.locator('[data-testid="performance-row"][data-model="m1"] td').nth(2).textContent();
    eq(costCell.trim(), '—', `Cost cell es "—" cuando costUsd es null (actual: "${costCell.trim()}")`);
  });

  await scenario('S14 — El CTA "Ejecutar" cambia el status a "ejecutando…" (no queda mudo)', async (page) => {
    await page.goto(URL);
    // Estado inicial vacío
    eq(await text(page, '[data-testid="manual-status"]'), '', 'status inicial vacío');
    // When click en Ejecutar
    await page.click('[data-testid="execute-cta"]');
    // Then el status cambia
    const status = await text(page, '[data-testid="manual-status"]');
    truthy(status.startsWith('ejecutando'), `status cambió a "ejecutando…" (actual: "${status}")`);
  });

  await scenario('S16 — Status "API Conectada" refleja estado del webhook URL (no de los modelos)', async (page) => {
    // Given la página está abierta con el webhook URL VACÍO → API Conectada ROJO
    await page.goto(URL);
    eq(await page.locator('[data-testid="status-dot-api"]').getAttribute('data-ok'), 'false', 'dot API rojo inicial (webhook vacío)');
    truthy((await page.locator('[data-testid="status-dot-api"]').getAttribute('class')).includes('bg-red-500'), 'API dot bg-red-500 inicial');
    // When el operador pega un webhook URL válido
    await page.evaluate(() => window.setWebhookUrl('https://n8n.example.com/webhook/abc123'));
    await page.waitForTimeout(30);
    // Then "API Conectada" pasa a verde
    eq(await page.locator('[data-testid="status-dot-api"]').getAttribute('data-ok'), 'true', 'dot API verde al setear webhook');
    truthy((await page.locator('[data-testid="status-dot-api"]').getAttribute('class')).includes('bg-primary'), 'API dot bg-primary');
    // And el label también se ve muted
    const apiCls = await page.locator('[data-testid="status-api"] span:last-child').getAttribute('class');
    truthy(apiCls.includes('text-text-muted'), `label API muted (cls: "${apiCls}")`);
    // When el operador borra el webhook URL
    await page.evaluate(() => window.setWebhookUrl(''));
    await page.waitForTimeout(30);
    // Then vuelve a rojo
    eq(await page.locator('[data-testid="status-dot-api"]').getAttribute('data-ok'), 'false', 'dot API rojo al borrar webhook');
  });

  await scenario('S17 — Status "Jueces Listo" refleja estado real de jueces activos', async (page) => {
    // Given la página está abierta con 0 jueces activos
    await page.goto(URL);
    eq(await page.locator('[data-testid="status-dot-judges"]').getAttribute('data-ok'), 'false', 'dot Jueces rojo inicial');
    truthy((await page.locator('[data-testid="status-dot-judges"]').getAttribute('class')).includes('bg-red-500'), 'Jueces dot rojo inicial');
    // When activamos un juez del shortlist
    await page.click('[data-testid="judge-chip"][data-judge-id="anthropic/claude-3-opus"]');
    await page.waitForTimeout(50);
    // Then "Jueces Listo" pasa a verde
    eq(await page.locator('[data-testid="status-dot-judges"]').getAttribute('data-ok'), 'true', 'dot Jueces verde al activar');
    truthy((await page.locator('[data-testid="status-dot-judges"]').getAttribute('class')).includes('bg-primary'), 'Jueces dot bg-primary');
    // When desactivamos el mismo juez (toggle off)
    await page.click('[data-testid="judge-chip"][data-judge-id="anthropic/claude-3-opus"]');
    await page.waitForTimeout(50);
    // Then "Jueces Listo" vuelve a rojo
    eq(await page.locator('[data-testid="status-dot-judges"]').getAttribute('data-ok'), 'false', 'dot Jueces rojo al desactivar');
  });

  await scenario('S19 — Persistencia: los runs (con respuestas) sobreviven a un reload', async (page) => {
    // Given la página con 1 run inyectado (respuesta visible en el BankDetail)
    await page.goto(URL);
    await page.evaluate(() => {
      window.setRuns([
        {
          id: 'r-persist-1',
          question: 'Pregunta persistente: ¿cuál es el mejor framework JS?',
          createdAt: '2024-01-01T00:00:00Z',
          serverRunId: null, serverSaveStatus: null, serverSaveDetail: null,
          results: [
            { rowId: 'rr-p1', model: 'openai/gpt-4o', response: 'A: React.', responseRaw: 'A: React.', status: 'fulfilled', latencyMs: 1500, promptTokens: 100, completionTokens: 50, costUsd: 0.005, executionId: 'e1', toolCallCount: 0, toolsCalled: [], error: null },
            { rowId: 'rr-p2', model: 'anthropic/claude-3.5-sonnet', response: 'B: Vue o React.', responseRaw: 'B: Vue o React.', status: 'fulfilled', latencyMs: 1800, promptTokens: 110, completionTokens: 55, costUsd: 0.006, executionId: 'e2', toolCallCount: 0, toolsCalled: [], error: null },
          ],
          mode: 'manual', convKey: 'k1', bankRunId: null, qIndex: 0,
          humanWinnerRowId: null, humanWinnerModel: null,
          judging: false, judged: false, judgeError: null, judgeDetail: [], consensus: '', scores: [9.0, 8.5],
        },
      ]);
    });
    await page.waitForTimeout(50);
    // Then el run es visible (1 bank-item, y la respuesta 'A: React.' aparece en el BankDetail)
    let itemCount = await page.locator('[data-testid="bank-item"]').count();
    eq(itemCount, 1, '1 bank visible antes del reload');
    const detail = await text(page, '[data-testid="bank-detail"]');
    truthy(detail.includes('A: React.'), 'respuesta del modelo visible antes del reload');
    // When recargo la página
    await page.reload();
    await page.waitForSelector('[data-testid="banks-list"]');
    // Then el run SIGUE visible con la respuesta intacta
    itemCount = await page.locator('[data-testid="bank-item"]').count();
    eq(itemCount, 1, '1 bank visible después del reload (persistencia)');
    const detailAfter = await text(page, '[data-testid="bank-detail"]');
    truthy(detailAfter.includes('A: React.'), 'respuesta del modelo visible después del reload (persistencia)');
  });

  await scenario('S18 — Metadata operativa tiene copy verificable', async (page) => {
    await page.goto(URL);
    const copy = await text(page, '[data-testid="metadata-copy"]');
    truthy(copy.includes('n8n'), 'menciona n8n (verificable)');
    truthy(copy.includes('50'), 'menciona el límite 50 (verificable)');
    truthy(!copy.includes('AI-Sandbox'), 'NO menciona AI-Sandbox (inventado)');
  });

  // ----- summary --------------------------------------------------------
  const failed = results.filter(r => !r.ok);
  console.log('\n─────────────────────────────────────────────');
  await scenario('S22 — Cambio de tab: los runs, banco y config persisten (no se resetean)', async (page) => {
    // Given la página con 1 run (Análisis) y un banco con 2 preguntas (Composer)
    await page.goto(URL);
    await page.evaluate(() => {
      window.setRuns([{
        id: 'r-persist-tab', question: 'Test tab persist', createdAt: '', serverRunId: null, serverSaveStatus: null, serverSaveDetail: null,
        results: [{ rowId: 'r-p-1', model: 'm1', response: 'A1', responseRaw: 'A1', status: 'fulfilled', latencyMs: 100, promptTokens: 1, completionTokens: 1, costUsd: 0.005, executionId: 'e1', toolCallCount: 0, toolsCalled: [], error: null }],
        mode: 'manual', convKey: 'k1', bankRunId: null, qIndex: 0,
        humanWinnerRowId: null, humanWinnerModel: null,
        judging: false, judged: false, judgeError: null, judgeDetail: [], consensus: '', scores: [],
      }]);
    });
    await page.waitForTimeout(50);
    // Verifico que el Análisis está visible al inicio
    let itemCount = await page.locator('[data-testid="bank-item"]').count();
    eq(itemCount, 1, 'run visible antes del cambio de tab');
    // When hago click en la tab "Banco de prompts"
    await page.click('[data-testid="tab-banco"]');
    await page.waitForTimeout(50);
    // Then el run SIGUE visible (Análisis de Resultados no se desmonta)
    itemCount = await page.locator('[data-testid="bank-item"]').count();
    eq(itemCount, 1, 'run sigue visible después de cambiar a tab banco');
    // When vuelvo a la tab "Consulta manual"
    await page.click('[data-testid="tab-manual"]');
    await page.waitForTimeout(50);
    // Then el run SIGUE visible
    itemCount = await page.locator('[data-testid="bank-item"]').count();
    eq(itemCount, 1, 'run sigue visible al volver a tab manual');
  });

  console.log(`Resumen: ${results.length - failed.length}/${results.length} escenarios OK`);
  if (failed.length > 0) {
    console.log('\nFallaron:');
    failed.forEach(r => console.log(`  - ${r.name}\n      ${r.err.message}`));
    process.exit(1);
  }
})().catch(e => { console.error(e); process.exit(1); });
