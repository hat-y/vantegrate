import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, expect, type Page, type TestInfo } from '@playwright/test';
import { USERS, accountMenuButton, loginAs, openLauncher, tenantUrl } from './support';

/**
 * VantiOS panel geometry across client-side navigation. The panel is mounted once in the (app)
 * shell, but Setup hides the workspace tab rail while Sellium / Arconte show it, so the panel's
 * top edge has to follow the chrome on every route change with the panel left open.
 * The LLM is not needed: nothing is sent. Screenshots: $TMPDIR/vantios-e2e/.
 */
const SHOTS = path.join(process.env.TMPDIR ?? os.tmpdir(), 'vantios-e2e');
const PANEL_W = 416; // --vantios-panel-w: 26rem

async function shot(page: Page, info: TestInfo, name: string): Promise<void> {
  fs.mkdirSync(SHOTS, { recursive: true });
  const file = info.outputPath(`${name}.png`);
  await page.screenshot({ path: file });
  fs.copyFileSync(file, path.join(SHOTS, `${name}.png`));
}

/** Everything measured in the page, independent of the code under test. */
async function measure(page: Page) {
  return page.evaluate(() => {
    const rect = (el: Element | null) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, width: r.width };
    };
    const panel = document.querySelector('#vantios-panel');
    const rail = document.querySelector('nav[aria-label="Pestañas de trabajo"]');
    const header = document.querySelector('header');
    const railShown = rail && getComputedStyle(rail).display !== 'none';
    const composer = panel?.querySelector('textarea');
    const doc = document.documentElement;
    return {
      vw: doc.clientWidth,
      vh: window.innerHeight,
      panel: rect(panel),
      main: rect(document.querySelector('main')),
      composer: rect(composer ?? null),
      chromeBottom: Math.max(
        railShown ? (rail!.getBoundingClientRect().bottom) : 0,
        header ? header.getBoundingClientRect().bottom : 0,
      ),
      scrollW: doc.scrollWidth,
      docked: doc.getAttribute('data-vantios-docked'),
    };
  });
}

async function expectDocked(page: Page, where: string): Promise<void> {
  await expect(async () => {
    const m = await measure(page);
    const p = m.panel!;
    const msg = `${where}: ${JSON.stringify(m)}`;
    expect(m.docked, msg).toBe('true');
    expect(p.right, msg).toBeCloseTo(m.vw, 0);
    expect(p.width, msg).toBeCloseTo(PANEL_W, 0);
    expect(p.bottom, msg).toBeCloseTo(m.vh, 0);
    expect(p.top, msg).toBeCloseTo(m.chromeBottom, 0); // flush under the chrome: no gap, no overlap
    expect(m.main!.right, msg).toBeLessThanOrEqual(p.left + 1);
    expect(m.scrollW, msg).toBeLessThanOrEqual(m.vw);
    expect(m.composer!.bottom, msg).toBeLessThanOrEqual(m.vh);
    expect(m.composer!.top, msg).toBeGreaterThanOrEqual(p.top);
  }).toPass({ timeout: 5_000 });
}

async function toSellium(page: Page): Promise<void> {
  const launcher = await openLauncher(page);
  await launcher.getByTestId('app-launcher-tile').filter({ hasText: 'Sellium' }).click();
  await expect(page).toHaveURL(/\/sellium\//);
}
async function toArconte(page: Page): Promise<void> {
  const launcher = await openLauncher(page);
  await launcher.getByTestId('app-launcher-tile').filter({ hasText: 'Arconte' }).click();
  await expect(page).toHaveURL(/\/arconte\//);
}
async function toSetup(page: Page): Promise<void> {
  await accountMenuButton(page).click();
  await page.getByRole('menuitem', { name: 'Configuración' }).click();
  await expect(page).toHaveURL(/\/setup/);
}

test.describe('VantiOS panel across navigation', () => {
  test('desktop: stays open and docked going Setup → Sellium → Arconte → Setup, and Sellium → Setup', async ({
    browser,
  }, info) => {
    const { context, page } = await loginAs(browser, USERS.bravikAdmin);
    try {
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(tenantUrl('bravik', '/setup'));
      await page.waitForLoadState('networkidle');

      await page.keyboard.press('Control+j'); // the FAB keeps animating, so Playwright never sees it "stable"
      await expect(page.locator('#vantios-panel')).toHaveAttribute('data-open', 'true');
      await expectDocked(page, 'setup');
      await shot(page, info, 'nav-1-setup');

      for (const [name, go] of [
        ['sellium', toSellium],
        ['arconte', toArconte],
        ['setup-again', toSetup],
        ['sellium-again', toSellium],
        ['setup-last', toSetup],
      ] as const) {
        await go(page);
        await expect(page.locator('#vantios-panel')).toHaveAttribute('data-open', 'true');
        await expectDocked(page, name).catch(async (e) => {
          await shot(page, info, `nav-fail-${name}`);
          throw e;
        });
        await shot(page, info, `nav-ok-${name}`);
      }
      // Ctrl+J still closes it and releases the layout.
      await page.keyboard.press('Control+j');
      await expect(page.locator('html')).not.toHaveAttribute('data-vantios-docked', 'true');
    } finally {
      await context.close();
    }
  });

  test('mobile 390px: the sheet is a full-height sheet on Setup and on Sellium', async ({ browser }, info) => {
    const { context, page } = await loginAs(browser, USERS.bravikAdmin);
    try {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(tenantUrl('bravik', '/setup'));
      await page.waitForLoadState('networkidle');
      const open = page.getByRole('navigation', { name: 'Navegación móvil' }).getByRole('button', { name: 'VantiOS' });
      await open.click({ force: true });
      const panel = page.locator('#vantios-panel');
      await expect(panel).toHaveAttribute('data-open', 'true');
      await page.keyboard.press('Escape');
      await expect(panel).toHaveAttribute('data-open', 'false');
      await page.goto(tenantUrl('bravik', '/sellium/pedidos'));
      await page.waitForLoadState('networkidle');
      await open.click({ force: true });
      await expect(panel).toHaveAttribute('data-open', 'true');
      await expect(async () => {
        const m = await measure(page);
        expect(m.panel!.right).toBeCloseTo(m.vw, 0);
        expect(m.panel!.left).toBeCloseTo(0, 0);
        expect(m.panel!.bottom).toBeCloseTo(m.vh, 0); // after the slide-in
        expect(m.scrollW).toBeLessThanOrEqual(m.vw);
      }).toPass({ timeout: 5_000 });
      await shot(page, info, 'nav-mobile');
    } finally {
      await context.close();
    }
  });
});
