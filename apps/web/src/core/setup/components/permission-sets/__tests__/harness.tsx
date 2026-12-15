// Shared HTTP-boundary harness for the permission-set list / clone / delete tests.
import { vi } from 'vitest';
import type { PermissionSetDto } from '../../../permissions/types';

export const AT = '2026-01-01T00:00:00.000Z';

export function makeSet(over: Partial<PermissionSetDto> & { key: string; label: string }): PermissionSetDto {
  return {
    id: `id-${over.key}`,
    description: null,
    grants: [],
    createdAt: AT,
    updatedAt: AT,
    ...over,
  };
}

export const admins = makeSet({
  key: 'administrators',
  label: 'Administradores',
  description: 'Gestionan todo el Setup',
  grants: ['setup:manage', 'tool.vantios:execute', 'tab.sellium.customers:available'],
});
export const sellers = makeSet({
  key: 'vendedores',
  label: 'Vendedores',
  description: 'Atienden clientes',
  grants: ['orders:read', 'tab.sellium.customers:available'],
});
export const auditors = makeSet({
  key: 'auditoria',
  label: 'Auditoría de facturas',
  description: 'Solo lectura de facturas',
  grants: ['tab.arconte.documents:visible'],
});

export const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

export type Calls = { method: string; url: string; body?: unknown }[];

/** people: assignments per set key; groups: [{key,label,sets:[setKey]}]; override: custom answer first. */
export function stubApi(opts: {
  people?: Record<string, number>;
  groups?: { key: string; label: string; sets: string[] }[];
  override?: (url: string, init?: RequestInit) => Response | undefined;
}) {
  const calls: Calls = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      calls.push({ method, url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      const custom = opts.override?.(url, init);
      if (custom) return custom;
      const m = /^\/api\/setup\/permission-sets\/([^/]+)\/assignments$/.exec(url);
      if (m) {
        const n = opts.people?.[decodeURIComponent(m[1])] ?? 0;
        return json({
          assignments: Array.from({ length: n }, (_, i) => ({
            userId: `u${i}`,
            email: `u${i}@x.test`,
            displayName: `Persona ${i}`,
            grantedAt: AT,
          })),
        });
      }
      if (url === '/api/setup/permission-set-groups' && method === 'GET') {
        return json({
          groups: (opts.groups ?? []).map((g) => ({
            id: `g-${g.key}`,
            key: g.key,
            label: g.label,
            componentSets: g.sets.map((k) => ({ id: `id-${k}`, key: k, label: k })),
            createdAt: AT,
            updatedAt: AT,
          })),
        });
      }
      return json({ message: `unexpected ${method} ${url}` }, 500);
    }),
  );
  return calls;
}
