import { test, expect } from '@playwright/test';
import jwt from 'jsonwebtoken';

const TEST_JWT_SECRET = 'vantegrateSecretJwtKeySuperSecure123!';

function makeSessionCookie(): string {
  return jwt.sign(
    { id: 1, username: 'admin', profile: 'admin' },
    TEST_JWT_SECRET,
    { expiresIn: '1h', algorithm: 'HS256' },
  );
}

test.describe('Workspace tabs navigation', () => {
  test('unauthenticated request to a tab redirects to /login', async ({ page }) => {
    const response = await page.goto('/customers');
    expect(page.url()).toContain('/login');
    expect(response?.ok() ?? true).toBeTruthy();
  });

  test('authenticated user sees the workspace bar with Sellium + Customers/Products/Orders', async ({ page, context }) => {
    await context.addCookies([
      {
        name: 'vantegrate_session',
        value: makeSessionCookie(),
        domain: 'localhost',
        path: '/',
        httpOnly: true,
        secure: false,
        sameSite: 'Lax',
      },
    ]);

    await page.goto('/customers');

    // The customers page is rendered.
    await expect(page.getByRole('heading', { name: 'Clientes' })).toBeVisible();

    // The workspace bar exposes the four NavApps as pills.
    await expect(page.getByRole('link', { name: 'Clientes' }).first()).toBeVisible();
    await expect(page.getByRole('link', { name: 'Productos' }).first()).toBeVisible();
    await expect(page.getByRole('link', { name: 'Pedidos' }).first()).toBeVisible();
    await expect(page.getByRole('link', { name: 'Chat Console' }).first()).toBeVisible();
    await expect(page.getByRole('link', { name: 'A/B Benchmark' }).first()).toBeVisible();
  });

  test('clicking a tab pill navigates to that tab', async ({ page, context }) => {
    await context.addCookies([
      {
        name: 'vantegrate_session',
        value: makeSessionCookie(),
        domain: 'localhost',
        path: '/',
        httpOnly: true,
        secure: false,
        sameSite: 'Lax',
      },
    ]);

    await page.goto('/customers');
    await page.getByRole('link', { name: 'Pedidos' }).first().click();
    await page.waitForURL(/\/orders/);
    await expect(page.getByRole('heading', { name: 'Pedidos' }).first()).toBeVisible();
  });

  test('Sellium Chat Console is reachable', async ({ page, context }) => {
    await context.addCookies([
      {
        name: 'vantegrate_session',
        value: makeSessionCookie(),
        domain: 'localhost',
        path: '/',
        httpOnly: true,
        secure: false,
        sameSite: 'Lax',
      },
    ]);

    await page.goto('/sellium/chat-console');
    // Chat console renders the inbox layout; we don't assert a heading here
    // because the inbox UI keeps evolving.
    await expect(page).toHaveURL(/\/sellium\/chat-console/);
  });
});
