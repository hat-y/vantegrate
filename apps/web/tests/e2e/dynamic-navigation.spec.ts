/**
 * dynamic-navigation.spec.ts — Playwright happy-path for dynamic launcher tiles.
 *
 * Covers: REQ-DYN-001, REQ-DYN-005, REQ-DYN-006, REQ-DYN-008, REQ-DYN-010.
 *
 * Prerequisites: a running dev server and backend with the admin-custom-objects
 * API available.  The spec skips when the backend is unreachable.
 */

import { test, expect } from '@playwright/test';

const BACKEND_URL = process.env.BACK_URL ?? 'http://localhost:3001';
const OBJECTS_ENDPOINT = `${BACKEND_URL}/api/admin/custom-objects/objects`;

test.describe('dynamic-navigation happy-path (REQ-DYN-001/005/006/008/010)', () => {
  test.beforeAll(async ({ request }) => {
    // Probe the backend — skip the suite if unreachable.
    try {
      const res = await request.get(`${BACKEND_URL}/api/health`, {
        timeout: 5_000,
      });
      if (!res.ok) throw new Error('backend not healthy');
    } catch {
      test.skip(true, 'Backend unreachable — skipping e2e dynamic-navigation');
    }
  });

  test('admin creates Ticket__c → launcher shows tile → navigates to EntityScreen', async ({
    page,
    request,
  }) => {
    // 1. Login as admin
    await page.goto('/login');
    await page.fill('input[name="username"]', 'admin');
    await page.fill('input[name="password"]', 'admin123');
    await page.click('button[type="submit"]');
    await page.waitForURL('**/dashboard');

    // 2. Create Ticket__c via admin API
    const createRes = await request.post(OBJECTS_ENDPOINT, {
      data: {
        apiName: 'Ticket__c',
        label: 'Ticket',
        pluralLabel: 'Tickets',
        isActive: true,
      },
    });
    expect(createRes.ok()).toBeTruthy();

    // 3. Visit the launcher mount point
    await page.goto('/');
    // Wait for launcher to render (useLauncherNavigation mounts)
    await page.waitForSelector('[data-testid="app-launcher"]', {
      timeout: 10_000,
    });

    // 4. Wait for the dynamic Tickets tile (≤ 30 s TTL)
    await page.waitForFunction(
      () => {
        const tiles = document.querySelectorAll('[data-testid="launcher-tile"]');
        return Array.from(tiles).some(
          (t) => t.textContent?.includes('Tickets'),
        );
      },
      { timeout: 35_000 },
    );

    // 5. Click the Tickets tile
    await page.click('text=Tickets');

    // 6. Assert EntityScreen route renders at /sellium/tickets
    await page.waitForURL('**/sellium/tickets');
    await expect(page.locator('[data-testid="entity-screen"]')).toBeVisible({
      timeout: 10_000,
    });

    // 7. Cleanup: disable the object
    await request.post(`${OBJECTS_ENDPOINT}/Ticket__c/disable`);
  });
});
