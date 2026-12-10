import { NextResponse } from 'next/server';
import { authorizeSetupAdmin, proxyToBack, upstreamBaseUrl } from '../_shared';
import { buildSetupObjectCatalog } from '@/core/setup/permissions/buildCatalog';

export const dynamic = 'force-dynamic';

type UpstreamObject = {
  apiName?: string;
  label?: string;
  pluralLabel?: string;
  isSystem?: boolean;
  isActive?: boolean;
};

type UpstreamField = {
  apiName?: string;
  label?: string;
  isActive?: boolean;
  displayOrder?: number;
};

async function fetchJson(
  cookieHeader: string,
  path: string,
): Promise<{ ok: true; body: unknown } | { ok: false; response: NextResponse }> {
  const res = await proxyToBack({ cookieHeader, path, method: 'GET' });
  if (!res.ok) {
    return { ok: false, response: res };
  }
  try {
    const body = (await res.json()) as unknown;
    return { ok: true, body };
  } catch {
    return {
      ok: false,
      response: NextResponse.json(
        { error: 'Respuesta inválida del catálogo de objetos.' },
        { status: 502 },
      ),
    };
  }
}

async function listAllObjects(cookieHeader: string): Promise<UpstreamObject[]> {
  const items: UpstreamObject[] = [];
  let page = 1;
  const pageSize = 100;

  for (;;) {
    const result = await fetchJson(
      cookieHeader,
      `/api/v1/objects?page=${page}&pageSize=${pageSize}`,
    );
    if (!result.ok) {
      throw result.response;
    }
    const body = result.body as {
      items?: UpstreamObject[];
      total?: number;
      page?: number;
      pageSize?: number;
    };
    const batch = Array.isArray(body.items) ? body.items : [];
    items.push(...batch);
    const total = typeof body.total === 'number' ? body.total : items.length;
    if (items.length >= total || batch.length === 0) break;
    page += 1;
    if (page > 50) break;
  }

  return items;
}

async function listFieldsForObject(
  cookieHeader: string,
  apiName: string,
): Promise<UpstreamField[]> {
  const result = await fetchJson(
    cookieHeader,
    `/api/v1/objects/${encodeURIComponent(apiName)}/schema`,
  );
  if (!result.ok) {
    // Skip objects whose schema cannot be read; still show the object row.
    return [];
  }
  const body = result.body as {
    fields?: { items?: UpstreamField[] };
  };
  return Array.isArray(body.fields?.items) ? body.fields.items : [];
}

/**
 * GET /api/setup/object-catalog
 *
 * Dynamic Configuración de objetos catalog from object_definitions + fields.
 * Admin-only. Categories are appended as a legacy supplement.
 */
export async function GET() {
  const auth = await authorizeSetupAdmin();
  if (!auth.ok) return auth.response;

  try {
    const objects = await listAllObjects(auth.cookieHeader);
    const fieldsByApiName = new Map<string, UpstreamField[]>();

    await Promise.all(
      objects
        .filter((o) => o.isActive !== false && typeof o.apiName === 'string')
        .map(async (o) => {
          const apiName = o.apiName as string;
          const fields = await listFieldsForObject(auth.cookieHeader, apiName);
          fieldsByApiName.set(apiName, fields);
        }),
    );

    const catalog = buildSetupObjectCatalog(
      objects.map((o) => ({
        apiName: String(o.apiName ?? ''),
        label: String(o.label ?? o.apiName ?? ''),
        pluralLabel: o.pluralLabel,
        isSystem: Boolean(o.isSystem),
        isActive: o.isActive !== false,
      })),
      new Map(
        [...fieldsByApiName.entries()].map(([apiName, fields]) => [
          apiName,
          fields.map((f) => ({
            apiName: String(f.apiName ?? ''),
            label: String(f.label ?? f.apiName ?? ''),
            isActive: f.isActive !== false,
            displayOrder:
              typeof f.displayOrder === 'number' ? f.displayOrder : 0,
          })),
        ]),
      ),
    );

    return NextResponse.json(catalog, {
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (err) {
    if (err instanceof NextResponse) return err;
    return NextResponse.json(
      {
        error: 'No se pudo armar el catálogo de objetos.',
        detail: err instanceof Error ? err.message : undefined,
        upstream: upstreamBaseUrl(),
      },
      { status: 502 },
    );
  }
}

