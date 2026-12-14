import { describe, expect, it } from 'vitest';
import { buildCatalogGroups, grantPhrase, type CatalogContext } from '../catalogRows';

const tab = (appName: string, appLabel: string, tabSlug: string, tabLabel: string) => ({
  appName,
  appLabel,
  tabSlug,
  tabLabel,
  tabId: `${appName}-${tabSlug}`,
  permApp: appName,
  permTab: tabSlug,
});
const ctx = (tabs: CatalogContext['tabs']): CatalogContext => ({ catalog: { objects: [], fields: [] }, tabs, actions: [] });

const ARCONTE: Array<[string, string, boolean]> = [
  ['arconte_documents:read', 'Ver documentos', false],
  ['arconte_documents:edit', 'Editar y reprocesar', false],
  ['arconte_documents:delete', 'Eliminar documentos', true],
  ['tool.arconte_approve:execute', 'Aprobar facturas', true],
  ['tool.arconte_export:execute', 'Exportar facturas aprobadas', true],
];

describe('catalog rows of Arconte app-level actions', () => {
  const withArconte = ctx([tab('arconte', 'Arconte', 'stats', 'Estadísticas'), tab('arconte', 'Arconte', 'inbox', 'Mesa de entrada')]);

  it('lists the five once, as phrases, with the sensitive ones marked', () => {
    const rows = buildCatalogGroups(withArconte)
      .filter((g) => g.app === 'Arconte')
      .flatMap((g) => g.rows)
      .filter((r) => ARCONTE.some(([k]) => k === r.key));
    expect(rows.map((r) => [r.key, r.phrase, r.sensitive])).toEqual(ARCONTE);
    expect(rows.every((r) => r.holds(new Set([r.key])) && !r.holds(new Set()))).toBe(true);
  });

  it('describes their grants as phrases, never as keys', () => {
    for (const [key, phrase] of ARCONTE) expect(grantPhrase(key, withArconte)).toBe(phrase);
  });

  it('are not listed where the organization has no Arconte tabs', () => {
    const rows = buildCatalogGroups(ctx([tab('sellium', 'Sellium', 'customers', 'Clientes')])).flatMap((g) => g.rows);
    expect(rows.some((r) => ARCONTE.some(([k]) => k === r.key))).toBe(false);
  });
});
