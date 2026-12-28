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
import { PERM_LABEL } from '@/core/setup/components/permission-set-detail/model';
import { tabMatrixToGrants } from '@/core/setup/permissions/tabCatalog';

describe('featureCatalog', () => {
  it('offers only actions the Rust grant model has (no :write)', () => {
    const offered = CONSOLE_FEATURE_CATALOG.flatMap((f) => f.actions.map((a) => a.action));
    expect(offered).not.toContain('write');
    expect(
      grantsToFeatureMatrix([]).every((row) => !('write' in row.enabled)),
    ).toBe(true);
  });

  it('maps tab slugs to feature defs (Sellium chat-console and Arconte consola)', () => {
    expect(findFeatureForTabSlug('comparator')).toBeUndefined();
    expect(findFeatureForTabSlug('chat-console')?.resource).toBe('chat');
    expect(findFeatureForTabSlug('consola')?.resource).toBe('chat');
    // «Arconte · Procesar» was retired with migration 0041: no tab opens a `process` feature.
    expect(findFeatureForTabSlug('process')).toBeUndefined();
  });

  it('round-trips feature grants without wiping unrelated keys', () => {
    const existing = [
      'customers:read',
      'tool.chat-console-read:execute',
      'tab.sellium.chat-console:available',
    ];
    const matrix = grantsToFeatureMatrix(existing).map((row) =>
      row.resource === 'chat'
        ? { ...row, enabled: { ...row.enabled, read: true, send: true } }
        : row,
    );
    const withFeatures = featureMatrixToGrants(matrix, existing);
    expect(withFeatures).toContain('customers:read');
    expect(withFeatures).toContain('tool.chat-console-read:execute');
    expect(withFeatures).toContain('tool.chat-console-send:execute');
    expect(withFeatures).toContain('tab.sellium.chat-console:available');
    expect(isConsoleFeatureGrantKey('tool.chat-console-send:execute')).toBe(true);
    expect(isConsoleFeatureGrantKey('chat:send')).toBe(true);
    expect(isConsoleFeatureGrantKey('customers:read')).toBe(false);
  });

  it('save path preserves tabs + objects when applying features', () => {
    const featureRows = grantsToFeatureMatrix([
      'tool.chat-console-send:execute',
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
              transfer: true,
              close: true,
              dismiss: true,
            },
          }
        : row,
    );
    const withFeatures = featureMatrixToGrants(featureRows, [
      'customers:read',
      'tool.chat-console-send:execute',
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
    expect(grants).toContain(featureGrantKey('chat', 'transfer'));
    expect(grants).toContain(featureGrantKey('chat', 'close'));
    expect(grants).toContain(featureGrantKey('chat', 'dismiss'));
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
      'transfer',
      'close',
      'dismiss',
      'summarize',
    ]);
    expect(chat?.actions.at(-1)?.label).toBe('Resumir conversaciones con IA');
  });

  it('maps console actions to real tool.chat-console-* grant keys on Sellium and Arconte tabs', () => {
    expect(
      CONSOLE_FEATURE_CATALOG.map((f) => [f.resource, f.tabSlugs, f.actions.map((a) => featureGrantKey(f.resource, a.action))]),
    ).toEqual([
      [
        'chat',
        ['chat-console', 'consola'],
        [
          'tool.chat-console-read:execute',
          'tool.chat-console-send:execute',
          'tool.chat-console-take-control:execute',
          'tool.chat-console-return-control:execute',
          'tool.chat-console-transfer:execute',
          'tool.chat-console-close:execute',
          'tool.chat-console-dismiss:execute',
          'tool.chat-console-summarize:execute',
        ],
      ],
      ['assistant_runtime', [], ['assistant_runtime:read']],
    ]);
    expect(CONSOLE_FEATURE_CATALOG.some((f) => f.label.includes('Procesar'))).toBe(false);
  });

  it('app-level actions of Arconte are exactly the eight the backend checks, outside any tab feature', () => {
    const arconte = APP_LEVEL_ACTIONS.filter((a) => a.appName === 'arconte');
    expect(arconte.map((a) => [a.key, a.label, a.sensitive])).toEqual([
      ['arconte_documents:read', 'Ver documentos', false],
      ['arconte_documents:edit', 'Editar documentos', false],
      ['arconte_documents:delete', 'Eliminar documentos', true],
      ['tool.arconte_reprocess:execute', 'Releer documentos', true],
      ['tool.arconte_approve:execute', 'Aprobar facturas', true],
      ['tool.arconte_export:execute', 'Exportar facturas aprobadas', true],
      ['tool.arconte_void:execute', 'Anular documentos', true],
      ['tool.arconte-settings:execute', 'Configurar Arconte', true],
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

  it('the Setup write grants of chat folders, bot environment and assistant runtime are catalogued for Sellium', () => {
    const sellium = APP_LEVEL_ACTIONS.filter((a) => a.appName === 'sellium');
    expect(sellium.map((a) => [a.key, a.label, a.sensitive])).toEqual([
      ['tool.sellium-orders-confirm:execute', 'Confirmar pedidos', false],
      ['tool.sellium-orders-dispatch:execute', 'Despachar pedidos', false],
      ['tool.sellium-orders-cancel:execute', 'Cancelar pedidos', true],
      ['tool.sellium-stock-adjust:execute', 'Ajustar stock', false],
      ['tool.sellium-channels:execute', 'Canales', true],
      ['tool.chat-folders:execute', 'Administrar carpetas y reglas del chat', true],
      ['tool.bot-environment:execute', 'Cambiar el entorno del bot', true],
      ['tool.assistant-runtime:execute', 'Configurar el asistente del chat', true],
      // Named as the refusals of the API name them.
      ['tool.sellium-export:execute', 'Exportar registros de Sellium', true],
      ['tool.sellium-import:execute', 'Traer registros desde un archivo', true],
    ]);
    expect(sellium.every((a) => a.hint.length > 0 && !a.hint.includes('_'))).toBe(true);
    expect(isAppActionGrantKey('tool.chat-folders:execute')).toBe(true);
    expect(isConsoleFeatureGrantKey('tool.chat-folders:execute')).toBe(false);
  });

  it('the hints of the order steps name what else to give with the words of the editor', () => {
    const hint = (key: string) => APP_LEVEL_ACTIONS.find((a) => a.key === key)?.hint;
    expect(hint('tool.sellium-orders-confirm:execute')).toContain(`«${PERM_LABEL.modify_all}»`);
    expect(hint('tool.sellium-orders-dispatch:execute')).toContain(
      `Para despachar todos, dale además «${PERM_LABEL.view_all}»`,
    );
  });
});
