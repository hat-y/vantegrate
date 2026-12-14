import { randomUUID } from 'node:crypto';
import http from 'node:http';
import {
  expect,
  type APIResponse,
  type Browser,
  type BrowserContext,
  type Page,
} from '@playwright/test';

/**
 * Shared helpers of the Rust e2e suite (T54). Everything is addressed by absolute URL because one
 * run talks to three tenants: http://<slug>.localhost:<web port> (the tenant comes from the host).
 */

export type TenantSlug = 'acme' | 'globex' | 'bravik' | 'e2e-provisioned';

export const PASSWORD = process.env.E2E_PASSWORD ?? 'E2e-Seed-Pass-1!';
const WEB_PORT = process.env.E2E_WEB_PORT ?? '3950';
export const API_URL = process.env.E2E_API_URL ?? 'http://127.0.0.1:3948';

/** Seeded users (tenants/<slug>/tenant.toml). The e-mail `admin@example.test` exists in acme and globex. */
export const USERS = {
  acmeAdmin: { slug: 'acme', email: 'admin@example.test', displayName: 'Acme Admin' },
  acmeAgent: { slug: 'acme', email: 'agent@example.test', displayName: 'Acme Agent' },
  globexAdmin: { slug: 'globex', email: 'admin@example.test', displayName: 'Globex Admin' },
  bravikAdmin: {
    slug: 'bravik',
    email: 'admin@bravik.example.test',
    displayName: 'Bravik Tool Admin',
  },
  /** The Vantegrate team account of the demo tenant: `[vantegrate_team]` of tenants/bravik/tenant.toml (S26). */
  bravikTeam: {
    slug: 'bravik',
    email: 'equipo@bravik.example.test',
    displayName: 'Equipo Vantegrate',
  },
  bravikOperator: {
    slug: 'bravik',
    email: 'operator@bravik.example.test',
    displayName: 'Bravik Tool Operator',
  },
} as const satisfies Record<string, { slug: TenantSlug; email: string; displayName: string }>;

export type SeedUser = (typeof USERS)[keyof typeof USERS];

export function tenantOrigin(slug: TenantSlug): string {
  const override = process.env[`E2E_${slug.toUpperCase().replace(/-/g, '_')}_URL`];
  return override ?? `http://${slug}.localhost:${WEB_PORT}`;
}

export function tenantUrl(slug: TenantSlug, path = '/'): string {
  return `${tenantOrigin(slug)}${path}`;
}

/** Unique per run and per call: tests never depend on what an earlier run left behind. */
export function unique(prefix: string): string {
  return `${prefix} ${Date.now().toString(36)}-${randomUUID().slice(0, 8)}`;
}

/** Where the shell sends a user after login: an app route, never the login or the landing itself. */
export const LANDED_IN_APP = (url: URL): boolean =>
  !['/login', '/inicio', '/dashboard'].includes(url.pathname);

/** Real login form (email + password), ending inside an app (the landing decides which) with the session cookies set. */
export async function login(page: Page, user: SeedUser): Promise<void> {
  await page.goto(tenantUrl(user.slug, '/login'));
  await page.getByLabel('Correo electrónico').fill(user.email);
  await page.getByLabel('Contraseña').fill(PASSWORD);
  await page.getByRole('button', { name: 'Entrar' }).click();
  await page.waitForURL(LANDED_IN_APP);
}

/** A fresh browser context + page logged in as `user` (cookies are per host, so tenants never mix). */
export async function loginAs(
  browser: Browser,
  user: SeedUser,
): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext();
  const page = await context.newPage();
  await login(page, user);
  return { context, page };
}

/** The BFF of the tenant, called with the page's session cookies (same path the UI uses). */
export function bff(
  page: Page,
  slug: TenantSlug,
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
  path: string,
  body?: unknown,
): Promise<APIResponse> {
  return page.request.fetch(tenantUrl(slug, path), {
    method,
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    data: body,
  });
}

/** Creates a record through the BFF and returns its id (asserts 201). */
export async function createRecord(
  page: Page,
  slug: TenantSlug,
  object: string,
  data: Record<string, unknown>,
  extra: Record<string, unknown> = {},
): Promise<{ id: string; body: Record<string, unknown> }> {
  const res = await bff(page, slug, 'POST', `/api/objects/${object}/records`, { data, ...extra });
  expect(res.status(), await res.text()).toBe(201);
  const body = (await res.json()) as Record<string, unknown>;
  expect(typeof body.id).toBe('string');
  return { id: body.id as string, body };
}

export interface ApiResult {
  status: number;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- test helper: the caller narrows
  body: any;
}

/**
 * Calls the Rust API directly with a `Host` header (the tenant comes from it). Node's `fetch`
 * drops a Host override, so this goes through `node:http`. Used for the public web-chat routes,
 * which have no BFF.
 */
export function apiCall(
  slug: TenantSlug,
  method: 'GET' | 'POST',
  path: string,
  options: { body?: unknown; headers?: Record<string, string> } = {},
): Promise<ApiResult> {
  const url = new URL(path, API_URL);
  const payload = options.body === undefined ? undefined : JSON.stringify(options.body);
  return new Promise((resolve, reject) => {
    const req = http.request(
      url,
      {
        method,
        headers: {
          Host: `${slug}.localhost`,
          Accept: 'application/json',
          ...(payload === undefined
            ? {}
            : { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) }),
          ...options.headers,
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let body: unknown = text;
          try {
            body = JSON.parse(text);
          } catch {
            /* keep the raw text */
          }
          resolve({ status: res.statusCode ?? 0, body });
        });
      },
    );
    req.on('error', reject);
    req.setTimeout(30_000, () => req.destroy(new Error(`timeout calling ${method} ${path}`)));
    if (payload !== undefined) req.write(payload);
    req.end();
  });
}

export function accountMenuButton(page: Page) {
  return page.getByRole('button', { name: /^Cuenta de / });
}

/**
 * The active workspace panel of an entity screen. Visited tabs stay mounted but hidden, and
 * `getByRole` ignores hidden elements, so this resolves to the panel the user is looking at.
 */
export function activePanel(page: Page, tabLabel: string) {
  return page.getByRole('tabpanel', { name: tabLabel });
}

/** Opens the app launcher from the header and returns it. */
export async function openLauncher(page: Page) {
  await page.getByRole('button', { name: 'Selector de aplicación' }).click();
  const launcher = page.getByTestId('app-launcher');
  await expect(launcher).toBeVisible();
  return launcher;
}

/** Opens every tab of the Sellium app from the launcher tile. */
export async function openSelliumApp(page: Page): Promise<void> {
  const launcher = await openLauncher(page);
  await launcher.getByTestId('app-launcher-tile').filter({ hasText: 'Sellium' }).click();
  await expect(launcher).toBeHidden();
}

/** A pill of the workspace tab bar (role `tab`, named by its label). */
export function tabPill(page: Page, label: string) {
  return page.getByRole('tab', { name: label, exact: true });
}
