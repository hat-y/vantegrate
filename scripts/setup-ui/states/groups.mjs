// Groups of sets: the states of its screens besides the plain one (see ../states.mjs). The demo has no
// groups: these answers only change inside the browser.
const ROUTE = '/setup/administracion/permission-set-groups';
const GROUP = 'Equipo de ventas';
const LONG = 'Administración y cobranzas de las sucursales del interior de la provincia de Santa Fe';
const DATE = '2026-01-01T00:00:00.000Z';

const component = (key, label) => ({ id: `sample-set-${key}`, key, label });
const SETS = [
  component('sample-seller', 'Vendedor'),
  component('sample-operator', 'Operador de Sellium'),
  component('sample-long', 'Responsable de la carga y aprobación de facturas de proveedores del interior'),
];
const grants = [
  ['orders:read', 'orders:create', 'orders:edit', 'customers:read', 'products:read', 'app.sellium:visible'],
  ['orders:delete', 'customers:create', 'customers:edit', 'customers:delete', 'products:edit', 'orders:view_all'],
  ['customers:read', 'products:create', 'products:delete', 'products:view_all', 'products:modify_all'],
];
const group = (key, label, description, componentSets, extra = {}) => ({
  id: `sample-${key}`,
  key,
  label,
  description,
  componentSets,
  createdAt: DATE,
  updatedAt: DATE,
  ...extra,
});
const GROUPS = [
  group('sample-sales', GROUP, 'Para quien atiende y vende', SETS.slice(0, 2), {
    mutingSetKey: 'sample-sales-muting',
    defaultAppSlug: 'sellium',
    peopleAssigned: 2,
  }),
  group('sample-long', LONG, `${LONG}. Carga, revisa y aprueba facturas.`, SETS, { peopleAssigned: 0 }),
];
const people = ['María Fernanda Rodríguez Etcheverry', 'Juan Pérez'].map((displayName, i) => ({
  userId: `sample-${i}`,
  email: `persona${i}@bravik.example.test`,
  displayName,
  grantedAt: DATE,
}));
const muting = (mutes) => ({
  id: 'sample-muting',
  key: 'sample-sales-muting',
  label: `Excepción de ${GROUP}`,
  permissionSetGroupId: 'sample-sample-sales',
  permissionSetGroupKey: 'sample-sales',
  mutes,
  createdAt: DATE,
  updatedAt: DATE,
});

const answers = {
  '/users': (body) => ({
    users: [
      ...body.users,
      ...people.map((p) => ({ id: p.userId, email: p.email, displayName: p.displayName, isActive: true, createdAt: DATE })),
    ],
  }),
  // The page is read again after it shows what the server sent.
  '/permission-set-groups': (body) => (Array.isArray(body) ? GROUPS : { ...body, groups: GROUPS }),
  '/permission-sets': (sets) => [
    ...sets,
    ...SETS.map((set, i) => ({
      ...set,
      description: i === 2 ? `${set.label}, con acceso a todos los productos` : 'Chat, clientes, pedidos y productos',
      // The demo's own operator set brings the screens, so the sample group does not contradict itself.
      grants: [...grants[i], ...(i === 1 ? (sets.find((s) => s.label === 'Operador de Sellium')?.grants ?? []) : [])],
      createdAt: DATE,
      updatedAt: DATE,
    })),
  ],
};
const manyMutes = [...new Set([...grants[0], ...grants[1]])];

/** The sample group does not exist on the server, so its own reads are answered here. */
async function sampleReads(page, mutes) {
  const reads = {
    '**/api/setup/permission-set-groups/sample-*/assignments': (url) => ({
      assignments: url.pathname.includes('sample-sales') ? people : [],
    }),
    '**/api/setup/muting-permission-sets/sample-sales-muting': () => muting(mutes),
  };
  for (const [pattern, body] of Object.entries(reads)) {
    await page.unroute(pattern);
    await page.route(pattern, (route) =>
      route.request().method() === 'GET' ? route.fulfill({ json: body(new URL(route.request().url())) }) : route.fallback(),
    );
  }
}

/**
 * The list comes from the server: the sample replaces it in the page data when the app navigates to
 * the screen again, inside the browser. Nothing is written.
 */
async function withGroups(page) {
  const match = (url) => url.pathname === ROUTE;
  await page.route(match, async (route) => {
    const response = await route.fetch();
    const inner = (value) => JSON.stringify(value).slice(1, -1);
    const body = (await response.text()).replace(inner({ initialGroups: [] }), inner({ initialGroups: GROUPS }));
    await route.fulfill({ response, body });
  });
  await page.evaluate(() => window.next.router.push('/setup/administracion/permission-sets'));
  await page.waitForURL((url) => url.pathname.endsWith('/permission-sets'));
  await page.evaluate((to) => window.next.router.push(to), ROUTE);
  await page.getByRole('table', { name: 'Grupos de conjuntos' }).or(page.getByText(LONG)).first().waitFor();
  await page.unroute(match);
}

async function open(page) {
  await withGroups(page);
  await page.locator('main').getByRole('button', { name: GROUP, exact: true }).click();
  await page.getByRole('heading', { name: 'Qué no puede' }).waitFor();
}

async function tab(page, name, ready) {
  await open(page);
  await page.getByRole('tab', { name }).click();
  await page.getByRole('button', { name: ready }).waitFor();
}

const sets = (page) => tab(page, 'Conjuntos', 'Agregar excepción');
async function persons(page) {
  await open(page);
  await page.getByRole('tab', { name: 'Personas' }).click();
  await page.getByText('2 de 2 personas').waitFor();
}
const dialog = (page, name) => page.getByRole('dialog', { name }).waitFor();

const inWindow = (before, button, title) => async (page) => {
  await before(page);
  await page.getByRole('button', { name: button, exact: true }).click();
  await dialog(page, title);
};

const state = (name, act, mutes = ['customers:delete']) => ({
  name,
  answers,
  act: async (page) => {
    await sampleReads(page, mutes);
    await act(page);
  },
});

export default {
  [ROUTE]: [
    state('con datos', withGroups),
    state('resumen', open),
    state('resumen en detalle', async (page) => {
      await open(page);
      await page.getByRole('button', { name: 'Ver detalle' }).click();
    }),
    state('conjuntos', sets),
    state('muchas excepciones', sets, manyMutes),
    state('resumen con muchas excepciones', open, manyMutes),
    state('personas', persons),
    state('ventana nombre y descripción', inWindow(open, 'Editar', 'Nombre y descripción')),
    state('ventana asignar', inWindow(persons, 'Asignar personas', 'Asignar personas')),
    state('ventana nuevo', inWindow(withGroups, 'Nuevo grupo', 'Nuevo grupo')),
    state('ventana agregar conjunto', inWindow(sets, 'Agregar conjunto', 'Agregar conjunto')),
    state('ventana agregar excepción', inWindow(sets, 'Agregar excepción', 'Agregar excepción')),
    state('ventana eliminar', inWindow(open, 'Eliminar', `Eliminar «${GROUP}»`)),
    state('ventana quitar persona', async (page) => {
      await persons(page);
      await page.locator('main').getByRole('button', { name: /^Acciones de «/ }).first().click();
  await page.getByRole('menuitem', { name: 'Quitar' }).click();
      await page.getByRole('dialog').waitFor();
    }),
    state('ventana salir sin guardar', async (page) => {
      await open(page);
      await page.getByRole('combobox', { name: 'Aplicación inicial' }).selectOption({ index: 0 });
      await page.getByRole('navigation', { name: 'Migas' }).getByRole('link', { name: 'Grupos de conjuntos' }).click();
      await dialog(page, 'Tenés cambios sin guardar');
    }),
  ],
};
