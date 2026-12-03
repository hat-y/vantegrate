import { NextResponse } from 'next/server';
import { authorizeSetupAdmin, proxyToBack, upstreamBaseUrl } from '../_shared';
import { customNavigation } from '@/custom/navigation/customNavigation';
import { mergeCustomObjectsIntoNav } from '@/core/components/navigation/mergeNav';
import { buildTabCatalog } from '@/core/setup/permissions/tabCatalog';

export const dynamic = 'force-dynamic';

type UpstreamObject = {
  apiName?: string;
  label?: string;
  pluralLabel?: string;
  isActive?: boolean;
};

/**
 * GET /api/setup/tab-catalog
 *
 * Dynamic Tab Settings catalog = static client nav + active custom objects.
 */
export async function GET() {
  const auth = await authorizeSetupAdmin();
  if (!auth.ok) return auth.response;

  try {
    const objects = await listActiveCustomObjects(auth.cookieHeader);
    const apps = mergeCustomObjectsIntoNav(
      customNavigation(),
      objects.map((o) => ({
        apiName: String(o.apiName ?? ''),
        label: o.label,
        pluralLabel: o.pluralLabel,
        isActive: o.isActive !== false,
      })),
      Date.now(),
    );
    const tabs = buildTabCatalog(apps);
    return NextResponse.json(
      { tabs },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  } catch (err) {
    if (err instanceof NextResponse) return err;
    return NextResponse.json(
      {
        error: 'No se pudo armar el catálogo de tabs.',
        detail: err instanceof Error ? err.message : undefined,
        upstream: upstreamBaseUrl(),
      },
      { status: 502 },
    );
  }
}

async function listActiveCustomObjects(
  cookieHeader: string,
): Promise<UpstreamObject[]> {
  const items: UpstreamObject[] = [];
  let page = 1;
  const pageSize = 100;

  for (;;) {
    const res = await proxyToBack({
      cookieHeader,
      path: `/api/objects?page=${page}&pageSize=${pageSize}`,
      method: 'GET',
    });
    if (!res.ok) {
      // Fall back to static nav only when objects API fails.
      return [];
    }
    const body = (await res.json()) as {
      items?: UpstreamObject[];
      total?: number;
    };
    const batch = Array.isArray(body.items) ? body.items : [];
    items.push(...batch.filter((o) => o.isActive !== false));
    const total = typeof body.total === 'number' ? body.total : items.length;
    if (items.length >= total || batch.length === 0) break;
    page += 1;
    if (page > 50) break;
  }

  return items;
}

