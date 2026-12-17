// Grants semantics of the redesigned set editor (T5): every choice the screen offers must produce
// exactly the grant keys the matrices produced before, so a saved set means the same thing.
import { describe, expect, it } from 'vitest';
import {
  applyFieldLevel,
  applyFieldLevelToAll,
  applyObjectRow,
  buildSummary,
  dirtyTabsOf,
  levelOfRow,
  missingDependencies,
  rowWithLevel,
  rowWithPermission,
  setFeatureAction,
  setTabAccess,
  withSeededFields,
  type AccessLevel,
} from '../model';
import {
  combineMatrices,
  grantsToFieldMatrix,
  grantsToMatrix,
  matrixToGrants,
  type ObjectMatrixRow,
} from '../../../permissions/grantsMatrix';
import { tabMatrixToGrants, type TabCatalogEntry } from '../../../permissions/tabCatalog';
import { featureMatrixToGrants, grantsToFeatureMatrix } from '../../../permissions/featureCatalog';
import type { ObjectCatalogEntry, SetupObjectCatalog } from '../../../permissions/objectCatalog';

const OBJECTS: ObjectCatalogEntry[] = [
  { resource: 'customers', label: 'Cliente', apiName: 'Customer', isSystem: true },
  { resource: 'orders', label: 'Pedido', apiName: 'Order', isSystem: true },
];
const CATALOG: SetupObjectCatalog = {
  objects: OBJECTS,
  fields: [
    { resource: 'customers', objectLabel: 'Cliente', fieldApiName: 'name', fieldLabel: 'Nombre' },
    { resource: 'customers', objectLabel: 'Cliente', fieldApiName: 'email', fieldLabel: 'Email' },
    { resource: 'orders', objectLabel: 'Pedido', fieldApiName: 'total', fieldLabel: 'Total' },
  ],
};
const TAB: TabCatalogEntry = {
  appName: 'sellium',
  appLabel: 'Sellium',
  tabSlug: 'chat-console',
  tabLabel: 'Consola de chat',
  tabId: 'tab-sellium-chat-console',
  permApp: 'sellium',
  permTab: 'chat-console',
};

const row = (grants: string[], resource = 'customers'): ObjectMatrixRow =>
  grantsToMatrix(grants, OBJECTS).find((r) => r.resource === resource)!;
const keysOf = (r: ObjectMatrixRow) => matrixToGrants([r], [], OBJECTS);

describe('access level ↔ the six object grants', () => {
  const cases: [AccessLevel, string[]][] = [
    ['none', []],
    ['view', ['customers:read']],
    ['edit', ['customers:create', 'customers:edit', 'customers:read']],
    [
      'full',
      [
        'customers:create',
        'customers:delete',
        'customers:edit',
        'customers:modify_all',
        'customers:read',
        'customers:view_all',
      ],
    ],
  ];
  it.each(cases)('«%s» writes exactly its grant keys and reads back as the same level', (level, keys) => {
    const next = rowWithLevel(row([]), level);
    expect(keysOf(next)).toEqual(keys);
    expect(levelOfRow(grantsToMatrix(keys, OBJECTS)[0])).toBe(level);
  });

  it('is «custom» when the grants match no level', () => {
    expect(levelOfRow(row(['customers:read', 'customers:delete']))).toBe('custom');
    expect(levelOfRow(row(['customers:read', 'customers:view_all']))).toBe('custom');
  });

  it('turns each of the six permissions on and off as its own grant key', () => {
    const actions = ['read', 'create', 'edit', 'delete', 'view_all', 'modify_all'] as const;
    for (const action of actions) {
      // Give it every dependency first, so the toggle itself is the only change.
      let r = rowWithLevel(row([]), 'full');
      r = rowWithPermission(r, action, false).row;
      expect(keysOf(r)).not.toContain(`customers:${action}`);
      r = rowWithLevel(row([]), 'full');
      expect(keysOf(r)).toContain(`customers:${action}`);
    }
  });
});

describe('dependencies are explicit, never a silent cascade', () => {
  it('turning Eliminar off also turns Modificar los de todos off and says so', () => {
    const full = row(['customers:read', 'customers:create', 'customers:edit', 'customers:delete', 'customers:view_all', 'customers:modify_all']);
    const { row: next, removed } = rowWithPermission(full, 'delete', false);
    expect(removed).toEqual(['modify_all']);
    expect(keysOf(next)).not.toContain('customers:modify_all');
  });

  it('blocks a permission until the ones it needs are on, and names them', () => {
    const none = row([]);
    expect(missingDependencies(none, 'create')).toEqual(['read']);
    expect(missingDependencies(none, 'modify_all')).toEqual(['edit', 'delete', 'view_all']);
    expect(missingDependencies(rowWithLevel(none, 'view'), 'create')).toEqual([]);
    expect(missingDependencies(none, 'read')).toEqual([]);
  });

  it('does not turn dependencies on by itself when a blocked permission is forced', () => {
    const r = rowWithPermission(row([]), 'create', true).row;
    expect(keysOf(r)).toEqual(['customers:create']);
  });

  it('reports what else went off when the base permission is removed', () => {
    const full = rowWithLevel(row([]), 'full');
    const { row: next, removed } = rowWithPermission(full, 'read', false);
    expect(keysOf(next)).toEqual([]);
    expect([...removed].sort()).toEqual(['create', 'delete', 'edit', 'modify_all', 'view_all']);
    const edit = rowWithLevel(row([]), 'edit');
    const lost = rowWithPermission(edit, 'edit', false);
    expect(keysOf(lost.row)).toEqual(['customers:create', 'customers:read']);
    expect(lost.removed).toEqual([]);
  });
});

describe('applying an object choice to the grants', () => {
  it('keeps field Editar when an unrelated permission changes on an object without Editar', () => {
    const grants = ['customers:read', 'customers.name:read', 'customers.name:edit', 'customers.email:read'];
    const next = rowWithPermission(row(grants), 'delete', true).row;
    const out = applyObjectRow(grants, CATALOG, 'customers', next);
    expect(out.grants).toContain('customers.name:edit');
    expect(out.fieldsDowngraded).toBe(0);
  });

  it('opening and saving without changes keeps every grant, including keys outside the catalog', () => {
    const grants = [
      'customers:read',
      'customers.name:read',
      'customers.email:read',
      'customers.legacy_field:read',
      'orders:write',
      'orders.total:read',
      'orders.total:edit',
      'tab.sellium.retired-tab:available',
      'tab.sellium.chat-console:visible',
      'tool.confirm-order:execute',
    ];
    expect(withSeededFields(grants, CATALOG).sort()).toEqual([...grants].sort());
  });

  it('tab and console choices never add or remove a VantiOS tool grant', () => {
    const grants = ['tool.confirm-order:execute'];
    const opened = setTabAccess(grants, TAB, { available: true, visible: true });
    expect(opened.filter((k) => k.startsWith('tool.'))).toEqual(['tool.confirm-order:execute']);
    const closed = setTabAccess(opened, TAB, { available: false, visible: false });
    expect(closed.filter((k) => k.startsWith('tool.'))).toEqual(['tool.confirm-order:execute']);
  });

  it('replaces only that object’s keys and keeps every other grant', () => {
    const grants = ['orders:read', 'setup:manage', 'tool.vantios:execute', 'tab.sellium.customers:visible'];
    const out = applyObjectRow(grants, CATALOG, 'customers', rowWithLevel(row([]), 'view')).grants;
    expect(out).toEqual([...grants, 'customers:read', 'customers.email:read', 'customers.name:read'].sort());
  });

  it('drops the legacy :write alias like the old matrix did', () => {
    const out = applyObjectRow(['customers:write'], CATALOG, 'customers', row(['customers:write'])).grants;
    expect(out).toContain('customers:create');
    expect(out).toContain('customers:edit');
    expect(out).not.toContain('customers:write');
  });

  it('opens and closes the fields like the old seeding when the level changes, and says how many changed', () => {
    const edit = applyObjectRow([], CATALOG, 'customers', rowWithLevel(row([]), 'edit'));
    expect(edit.grants).toEqual(
      [
        'customers:create',
        'customers:edit',
        'customers:read',
        'customers.email:edit',
        'customers.email:read',
        'customers.name:edit',
        'customers.name:read',
      ].sort(),
    );
    expect(edit.fieldsChanged).toBe(2);
    const back = applyObjectRow(edit.grants, CATALOG, 'customers', rowWithLevel(row(edit.grants), 'none'));
    expect(back.grants).toEqual([]);
  });

  it('moves the fields from Editar to Ver when the object loses Editar', () => {
    const start = [
      'customers:read',
      'customers:edit',
      'customers.name:read',
      'customers.name:edit',
      'customers.email:read',
    ];
    const next = rowWithPermission(row(start), 'edit', false).row;
    const out = applyObjectRow(start, CATALOG, 'customers', next);
    expect(out.grants).toEqual(['customers:read', 'customers.email:read', 'customers.name:read'].sort());
    expect(out.fieldsDowngraded).toBe(1);
  });
});

describe('field Oculto / Ver / Editar ↔ the read / edit pair', () => {
  const base = ['customers:read', 'customers:edit'];
  it('writes the same keys the old Lectura / Edición checkboxes wrote', () => {
    const ver = applyFieldLevel(base, CATALOG, 'customers', 'name', 'view');
    expect(ver).toEqual([...base, 'customers.name:read'].sort());
    const editar = applyFieldLevel(base, CATALOG, 'customers', 'name', 'edit');
    expect(editar).toEqual([...base, 'customers.name:read', 'customers.name:edit'].sort());
    expect(applyFieldLevel(editar, CATALOG, 'customers', 'name', 'hidden')).toEqual([...base].sort());
    const rows = grantsToFieldMatrix(editar, CATALOG.fields);
    expect(rows.find((f) => f.fieldApiName === 'name')).toMatchObject({ canRead: true, canEdit: true });
  });

  it('applies one level to all fields, or only to the ones listed, leaving locked fields alone', () => {
    const all = applyFieldLevelToAll(base, CATALOG, 'customers', 'view');
    expect(all).toEqual([...base, 'customers.email:read', 'customers.name:read'].sort());
    const some = applyFieldLevelToAll(base, CATALOG, 'customers', 'edit', ['email']);
    expect(some).toEqual([...base, 'customers.email:edit', 'customers.email:read'].sort());
    const locked = applyFieldLevelToAll(base, CATALOG, 'customers', 'view', ['name', 'email'], ['name']);
    expect(locked).toEqual([...base, 'customers.email:read'].sort());
  });
});

describe('tab «Puede abrirla» / «La ve en su menú» ↔ the available / visible pair', () => {
  const sameAsOld = (available: boolean, visible: boolean) =>
    tabMatrixToGrants([{ ...TAB, available, visible }], ['orders:read']);

  it.each([
    [false, false, []],
    [true, false, ['tab.sellium.chat-console:available']],
    [true, true, ['tab.sellium.chat-console:available', 'tab.sellium.chat-console:visible']],
  ] as [boolean, boolean, string[]][])('available=%s visible=%s', (available, visible, keys) => {
    const out = setTabAccess(['orders:read'], TAB, { available, visible });
    expect(out).toEqual(['orders:read', ...keys].sort());
    expect(out).toEqual(sameAsOld(available, visible));
  });

  it('keeps visible only with available, as the old matrix did', () => {
    expect(setTabAccess([], TAB, { available: false, visible: true })).toEqual([]);
  });
});

describe('feature actions write real backend tool grant keys', () => {
  it('toggles `tool.chat-console-send:execute` and nothing else', () => {
    const out = setFeatureAction(['orders:read'], 'chat', 'send', true);
    expect(out).toEqual(['orders:read', 'tool.chat-console-send:execute']);
    const rows = grantsToFeatureMatrix(['orders:read']);
    rows.find((r) => r.resource === 'chat')!.enabled.send = true;
    expect(out).toEqual(featureMatrixToGrants(rows, ['orders:read']));
    expect(setFeatureAction(out, 'chat', 'send', false)).toEqual(['orders:read']);
  });
});

describe('the whole object block equals the old save', () => {
  it('produces what combineMatrices produced for the same rows', () => {
    const rows = grantsToMatrix([], OBJECTS).map((r) =>
      r.resource === 'customers' ? rowWithLevel(r, 'view') : r,
    );
    const old = combineMatrices(
      rows,
      grantsToFieldMatrix(['customers.name:read', 'customers.email:read'], CATALOG.fields),
      [],
      OBJECTS,
    );
    const mine = applyObjectRow([], CATALOG, 'customers', rowWithLevel(row([]), 'view')).grants;
    expect(mine).toEqual(old);
  });
});

describe('which tab holds the unsaved changes', () => {
  const base = ['customers:read', 'tab.sellium.chat-console:available', 'tool.chat-console-read:execute', 'setup:manage'];
  it('names Datos for object and field grants, Apps y acciones for tab, feature and tool grants', () => {
    expect(dirtyTabsOf(base, base, CATALOG)).toEqual([]);
    expect(dirtyTabsOf(base, [...base, 'customers.name:read'], CATALOG)).toEqual(['datos']);
    expect(dirtyTabsOf(base, [...base, 'orders:read'], CATALOG)).toEqual(['datos']);
    expect(dirtyTabsOf(base, [...base, 'tool.chat-console-send:execute'], CATALOG)).toEqual(['apps']);
    expect(dirtyTabsOf(base, [...base, 'tool.vantios-orders-confirm:execute'], CATALOG)).toEqual(['apps']);
    expect(dirtyTabsOf(base, [...base, 'tab.sellium.chat-console:visible', 'orders:read'], CATALOG)).toEqual([
      'datos',
      'apps',
    ]);
  });

  it('ignores order and duplicates', () => {
    expect(dirtyTabsOf(base, [...base].reverse().concat(base[0]), CATALOG)).toEqual([]);
  });
});

describe('the generated summary', () => {
  const summary = (grants: string[]) =>
    buildSummary({ grants, catalog: CATALOG, tabs: [TAB], actions: [] });

  it('lists what the set can do from its real grants and flags the sensitive ones', () => {
    const s = summary([
      'customers:read',
      'customers:delete',
      'orders:read',
      'orders:view_all',
      'orders:modify_all',
      'tab.sellium.chat-console:available',
      'tool.chat-console-read:execute',
    ]);
    const text = s.can.map((l) => l.text).join('\n');
    expect(text).toContain('Cliente');
    expect(s.can.find((l) => l.title === 'Cliente')?.parts).toEqual([
      { text: 'ver', sensitive: false },
      { text: 'eliminar', sensitive: true },
    ]);
    expect(s.can.find((l) => l.title === 'Pedido')?.parts.filter((p) => p.sensitive).map((p) => p.text)).toEqual([
      'ver los de todos',
      'modificar los de todos',
    ]);
    expect(s.sensitive).toEqual(['eliminar (cliente)', 'ver los de todos (pedido)', 'modificar los de todos (pedido)']);
    expect(text).toContain('Sellium · Consola de chat');
  });

  it('says what it cannot do and when nothing is sensitive', () => {
    const s = summary(['customers:read']);
    expect(s.sensitive).toEqual([]);
    expect(s.cannot.map((l) => l.text)).toContain('Sin acceso a Pedido.');
    expect(s.cannot.map((l) => l.text)).toContain('Cliente · no puede crear, editar, eliminar, ver los de todos, modificar los de todos.');
  });

  it('flags irreversible VantiOS actions as sensitive', () => {
    const s = buildSummary({
      grants: ['tool.vantios-arconte-approve:execute'],
      catalog: CATALOG,
      tabs: [],
      actions: [
        {
          key: 'arconte.approve_doc',
          app: 'arconte',
          label: 'Aprobar documento',
          description: 'd',
          grantKey: 'tool.vantios-arconte-approve:execute',
          requiredCapability: 'x:y',
          reversible: false,
        } as never,
      ],
    });
    expect(s.sensitive).toContain('aprobar documento (VantiOS)');
  });
});

describe('before saving', () => {
  it('opens the fields of an object that is open but whose fields were never set, like the old object save', () => {
    const out = withSeededFields(['customers:read', 'customers:edit', 'setup:manage'], CATALOG);
    expect(out).toEqual(
      [
        'customers:read',
        'customers:edit',
        'customers.email:edit',
        'customers.email:read',
        'customers.name:edit',
        'customers.name:read',
        'setup:manage',
      ].sort(),
    );
  });

  it('leaves alone an object that already has field grants, or no access', () => {
    const set = ['customers:read', 'customers.name:read', 'orders.total:read'];
    expect(withSeededFields(set, CATALOG)).toEqual([...set].sort());
  });
});
