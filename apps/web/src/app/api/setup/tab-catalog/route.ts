import { NextResponse } from 'next/server';
import type { AdminNavigationDto } from '@vantegrate/api-types';
import { authorizeSetupAdmin, proxyToBack, upstreamBaseUrl } from '../_shared';
import { buildTabCatalogFromAdminNavigation } from '@/core/setup/permissions/tabCatalog';

export const dynamic = 'force-dynamic';

/**
 * GET /api/setup/tab-catalog
 *
 * Configuración de pestañas catalog from the admin navigation (Rust
 * `/api/v1/admin/navigation`): the tabs the tenant really has, with their raw
 * slugs (Rust checks `tab.{app}.{slug}`; hyphens are never rewritten). No
 * static fallback: when the backend fails its error is relayed.
 */
export async function GET() {
  const auth = await authorizeSetupAdmin();
  if (!auth.ok) return auth.response;

  const res = await proxyToBack({
    cookieHeader: auth.cookieHeader,
    path: '/api/v1/admin/navigation',
    method: 'GET',
  });
  if (!res.ok) return res;

  try {
    const body = (await res.json()) as Partial<AdminNavigationDto> | null;
    // A 200 whose body is not `{apps: [...]}` is a broken upstream, not an empty catalog.
    if (!body || typeof body !== 'object' || !Array.isArray(body.apps)) {
      throw new Error('malformed admin navigation');
    }
    const apps = body.apps;
    return NextResponse.json(
      { tabs: buildTabCatalogFromAdminNavigation(apps) },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  } catch {
    return NextResponse.json(
      {
        error: 'No se pudo armar el catálogo de tabs.',
        upstream: upstreamBaseUrl(),
      },
      { status: 502 },
    );
  }
}
