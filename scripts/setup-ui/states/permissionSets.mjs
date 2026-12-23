// Permission sets: the states of its screens besides the plain one (see ../states.mjs).
const ROUTE = '/setup/administracion/permission-sets';
const SET = 'Operador de Sellium';

/** Twelve more apps and sixty more actions, to see the screens with a large catalogue. */
const NAMES = ['Compras', 'Stock', 'Logística', 'Tesorería', 'Contabilidad', 'Recursos Humanos', 'Producción', 'Reclamos', 'Marketing', 'Proyectos', 'Mantenimiento', 'Atención posventa'];
const manyApps = {
  '/tab-catalog': ({ tabs }) => ({
    tabs: [
      ...tabs,
      ...NAMES.flatMap((label, i) =>
        ['Panel', 'Órdenes de la sucursal y del depósito central'].map((tabLabel, j) => ({
          appName: `sample-${i}`,
          appLabel: label,
          tabSlug: `screen-${j}`,
          tabLabel,
          tabId: `tab-sample-${i}-${j}`,
          permApp: `sample-${i}`,
          permTab: `screen-${j}`,
        })),
      ),
    ],
  }),
  '/vantios/actions': (actions) => [
    ...actions,
    ...Array.from({ length: 60 }, (_, i) => ({
      key: `sample.action_${i}`,
      app: 'records',
      label: `Acción de muestra número ${i + 1}`,
      description: 'Confirma, envía o anula registros de una sucursal después de pedir confirmación.',
      grantKey: `tool.sample-${i}:execute`,
      reversible: i % 7 !== 0,
    })),
  ],
};

async function open(page) {
  await page.locator('main').getByRole('button', { name: SET, exact: true }).click();
  await page.getByRole('heading', { name: 'Qué puede hacer' }).waitFor();
}

async function permissions(page) {
  await open(page);
  await page.getByRole('tab', { name: /^Permisos/ }).click();
  await page.getByRole('searchbox', { name: 'Buscar app, pantalla o permiso' }).waitFor();
}

const openApp = async (page, name) => {
  await permissions(page);
  await page.locator('main').getByRole('button', { name, exact: true }).click();
  await page.getByRole('button', { name: 'Todas las apps' }).waitFor();
  // The address follows a moment later: the warning on leaving compares against it.
  await page.waitForURL(/[?&]app=/);
};

/** On a phone a screen opens to its controls; the cards only show up once the table measured itself. */
async function openClients(page) {
  if (page.viewportSize().width < 720) await page.locator('main').getByRole('button', { name: /^Clientes/ }).click();
}

/** Leaves one unsaved change: nothing is ever saved. */
async function change(page) {
  await openApp(page, 'Sellium');
  await openClients(page);
  await page.getByRole('combobox', { name: 'En el menú: Clientes' }).selectOption('no');
  await page.getByRole('region', { name: 'Cambios sin guardar' }).waitFor();
}

async function people(page) {
  await open(page);
  await page.getByRole('tab', { name: 'Personas' }).click();
  await page.getByRole('button', { name: 'Asignar personas' }).waitFor();
}

const dialog = (page, name) => page.getByRole('dialog', { name }).waitFor();

export default {
  [ROUTE]: [
    { name: 'resumen', act: open },
    {
      name: 'resumen en detalle',
      act: async (page) => {
        await open(page);
        await page.getByRole('button', { name: 'Ver detalle' }).click();
      },
    },
    { name: 'permisos', act: permissions },
    { name: 'app abierta con un cambio', act: change },
    {
      name: 'campos',
      act: async (page) => {
        await openApp(page, 'Sellium');
        await openClients(page);
        await page.getByRole('button', { name: /^Campos de Cliente/ }).click();
        await page.getByRole('region', { name: 'Cliente: nivel y campos' }).waitFor();
      },
    },
    { name: 'muchas apps', answers: manyApps, act: permissions },
    { name: 'muchas acciones', answers: manyApps, act: (page) => openApp(page, 'VantiOS') },
    { name: 'configuración', act: (page) => openApp(page, 'Configuración') },
    { name: 'personas', act: people },
    {
      name: 'ventana asignar personas',
      act: async (page) => {
        await people(page);
        await page.getByRole('button', { name: 'Asignar personas' }).click();
        await dialog(page, 'Asignar personas');
      },
    },
    {
      // A set of the system only shows them («Ver datos»).
      name: 'ventana nombre y descripción',
      act: async (page) => {
        await open(page);
        await page.getByRole('button', { name: /^(Editar|Ver datos)$/ }).click();
        await dialog(page, 'Nombre y descripción');
      },
    },
    {
      name: 'ventana nuevo',
      act: async (page) => {
        await page.getByRole('button', { name: 'Nuevo conjunto' }).click();
        await dialog(page, 'Nuevo conjunto');
      },
    },
    {
      name: 'ventana clonar',
      act: async (page) => {
        await open(page);
        await page.getByRole('button', { name: 'Clonar', exact: true }).click();
        await dialog(page, `Clonar «${SET}»`);
      },
    },
    {
      name: 'ventana eliminar',
      act: async (page) => {
        await open(page);
        await page.getByRole('button', { name: 'Eliminar', exact: true }).click();
        await page.getByRole('dialog', { name: `Eliminar «${SET}»` }).getByRole('textbox').waitFor();
      },
    },
    {
      name: 'ventana salir sin guardar',
      act: async (page) => {
        await change(page);
        await page.getByRole('navigation', { name: 'Migas' }).getByRole('link', { name: 'Conjuntos de permisos' }).click();
        await dialog(page, 'Tenés cambios sin guardar');
      },
    },
  ],
};
