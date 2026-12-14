import { describe, expect, it } from 'vitest';
import {
  CONSOLE_FEATURE_CATALOG,
  featureGrantKey,
  featureMatrixToGrants,
  findFeatureForTabSlug,
  grantsToFeatureMatrix,
  isConsoleFeatureGrantKey,
  APP_LEVEL_ACTIONS,
  isAppActionGrantKey,
} from '@/core/setup/permissions/featureCatalog';
import { tabMatrixToGrants } from '@/core/setup/permissions/tabCatalog';

describe('featureCatalog', () => {
  it('offers only actions the Rust grant model has (no :write)', () => {
    const offered = CONSOLE_FEATURE_CATALOG.flatMap((f) => f.actions.map((a) => a.action));
    expect(offered).not.toContain('write');
    expect(
      grantsToFeatureMatrix([]).every((row) => !('write' in row.enabled)),
    ).toBe(true);
  });

  it('maps tab slugs to feature defs', () => {
    expect(findFeatureForTabSlug('comparator')).toBeUndefined();
    expect(findFeatureForTabSlug('chat-console')?.resource).toBe('chat');
    // «Arconte · Procesar» was retired with migration 0041: no tab opens a `process` feature.
    expect(findFeatureForTabSlug('process')).toBeUndefined();
  });

  it('round-trips feature grants without wiping unrelated keys', () => {
    const existing = [
      'customers:read',
      'chat:read',
      'tab.sellium.chat-console:available',
    ];
    const matrix = grantsToFeatureMatrix(existing).map((row) =>
      row.resource === 'chat'
        ? { ...row, enabled: { ...row.enabled, read: true, send: true } }
        : row,
    );
    const withFeatures = featureMatrixToGrants(matrix, existing);
    expect(withFeatures).toContain('customers:read');
    expect(withFeatures).toContain('chat:read');
    expect(withFeatures).toContain('chat:send');
    expect(withFeatures).toContain('tab.sellium.chat-console:available');
    expect(isConsoleFeatureGrantKey('chat:send')).toBe(true);
    expect(isConsoleFeatureGrantKey('customers:read')).toBe(false);
  });

  it('save path preserves tabs + objects when applying features', () => {
    const featureRows = grantsToFeatureMatrix([
      'chat:send',
      'customers:read',
    ]).map((row) =>
      row.resource === 'chat'
        ? {
            ...row,
            enabled: {
              ...row.enabled,
              read: true,
              send: true,
              take_control: true,
              return_control: true,
              manage_folders: true,
              configure_agent: true,
            },
          }
        : row,
    );
    const withFeatures = featureMatrixToGrants(featureRows, [
      'customers:read',
      'chat:send',
      'tab.sellium.chat-console:visible',
    ]);
    const grants = tabMatrixToGrants(
      [
        {
          appName: 'sellium',
          appLabel: 'Sellium',
          tabSlug: 'chat-console',
          tabLabel: 'Chat',
          tabId: 'tab-sellium-chat',
          permApp: 'sellium',
          permTab: 'chat-console',
          available: true,
          visible: true,
        },
      ],
      withFeatures,
    );
    expect(grants).toContain('customers:read');
    expect(grants).toContain(featureGrantKey('chat', 'read'));
    expect(grants).toContain(featureGrantKey('chat', 'send'));
    expect(grants).toContain(featureGrantKey('chat', 'take_control'));
    expect(grants).toContain(featureGrantKey('chat', 'return_control'));
    expect(grants).toContain(featureGrantKey('chat', 'manage_folders'));
    expect(grants).toContain(featureGrantKey('chat', 'configure_agent'));
    expect(grants).toContain('tab.sellium.chat-console:available');
    expect(grants).toContain('tab.sellium.chat-console:visible');
    expect(CONSOLE_FEATURE_CATALOG.some((f) => f.resource === 'process')).toBe(
      false,
    );
  });

  it('lists chat HITL actions in the console catalog', () => {
    const chat = CONSOLE_FEATURE_CATALOG.find((f) => f.resource === 'chat');
    expect(chat?.actions.map((a) => a.action)).toEqual([
      'read',
      'send',
      'take_control',
      'return_control',
      'manage_folders',
      'configure_agent',
    ]);
  });

  it('keeps the keys of the remaining features exactly as they were', () => {
    expect(
      CONSOLE_FEATURE_CATALOG.map((f) => [f.resource, f.tabSlugs, f.actions.map((a) => featureGrantKey(f.resource, a.action))]),
    ).toEqual([
      [
        'chat',
        ['chat-console'],
        [
          'chat:read',
          'chat:send',
          'chat:take_control',
          'chat:return_control',
          'chat:manage_folders',
          'chat:configure_agent',
        ],
      ],
      ['assistant_runtime', [], ['assistant_runtime:read']],
    ]);
    expect(CONSOLE_FEATURE_CATALOG.some((f) => f.label.includes('Procesar'))).toBe(false);
  });

  it('app-level actions of Arconte are exactly the five the backend checks, outside any tab feature', () => {
    const arconte = APP_LEVEL_ACTIONS.filter((a) => a.appName === 'arconte');
    expect(arconte.map((a) => [a.key, a.label, a.sensitive])).toEqual([
      ['arconte_documents:read', 'Ver documentos', false],
      ['arconte_documents:edit', 'Editar y reprocesar', false],
      ['arconte_documents:delete', 'Eliminar documentos', true],
      ['tool.arconte_approve:execute', 'Aprobar facturas', true],
      ['tool.arconte_export:execute', 'Exportar facturas aprobadas', true],
    ]);
    expect(APP_LEVEL_ACTIONS.some((a) => a.key.startsWith('tool.vantios-'))).toBe(false);
    expect(arconte.every((a) => a.hint.length > 0 && !a.hint.includes('_'))).toBe(true);
    // They are not a tab feature: the tab-feature keys stay what they were.
    expect(CONSOLE_FEATURE_CATALOG.some((f) => f.resource === 'arconte_documents')).toBe(false);
    expect(isAppActionGrantKey('tool.arconte_approve:execute')).toBe(true);
    expect(isAppActionGrantKey('tool.vantios-arconte-approve:execute')).toBe(false);
    expect(isAppActionGrantKey('arconte_documents:read')).toBe(true);
    expect(isConsoleFeatureGrantKey('arconte_documents:read')).toBe(false);
  });
});
