// Company and its apps: the states of its screens besides the plain one (see ../states.mjs). The demo
// has no company data nor anything hidden: these answers only change inside the browser.
const loaded = {
  '/settings/company': (company) => ({
    ...company,
    legalName: 'Distribuidora de Alimentos del Litoral S.R.L.',
    taxId: '30-71234567-1',
  }),
};

const LONG = 'Seguimiento de entregas y devoluciones de la zona norte';

/** One hidden screen, one long name, a hidden app and one that is not contracted. */
const apps = {
  '/setup/navigation': (body) => {
    const [first, ...rest] = body.apps;
    const tabs = first.tabs.map((tab, i) =>
      i === 1 ? { ...tab, isActive: false } : i === 2 ? { ...tab, label: LONG } : tab,
    );
    const extra = (slug, label, over) => ({ ...first, slug, label, tabs: [], ...over });
    return {
      // The products the company does not have, after the apps; one with a long description.
      products: [
        ...(body.products ?? []),
        { slug: 'sample', label: LONG, description: `${LONG}, con todos los avisos y sus reportes de cada semana.`, licensed: false },
      ],
      apps: [
        { ...first, tabs },
        ...rest,
        extra('reportes', 'Reportes anteriores', { isActive: false }),
        extra('compras', 'Compras', { licensed: false }),
      ],
    };
  },
};

const window_ = (name, open) => ({
  name,
  answers: loaded,
  act: async (page) => {
    await page.getByRole('button', { name: open }).first().click();
    await page.getByRole('dialog').waitFor();
  },
});

const inApp = async (page) => {
  await page.getByRole('link', { name: 'Sellium', exact: true }).filter({ visible: true }).last().click();
  await page.getByRole('heading', { name: 'Así se ve arriba' }).waitFor();
};

const rename = async (page, label) => {
  await page.getByRole('button', { name: `Acciones de «${label}»` }).click();
  await page.getByRole('menuitem', { name: 'Cambiar nombre' }).click();
  await page.getByRole('dialog').waitFor();
};

export default {
  '/setup/administracion/empresa': [
    { name: 'con datos', answers: loaded },
    {
      name: 'moneda sin guardar',
      answers: loaded,
      act: async (page) => {
        await page.getByRole('radio', { name: /Dólar/ }).check();
        await page.getByRole('region', { name: 'Cambios sin guardar' }).waitFor();
      },
    },
    window_('ventana nombre', /^Nombre visible/),
    window_('ventana logo', /^Logo/),
    window_('ventana cuit', /^CUIT/),
    window_('ventana zona horaria', /^Zona horaria/),
  ],
  '/setup/administracion/navegacion': [
    { name: 'con ocultas', answers: apps },
    { name: 'pagina de una app', answers: apps, act: inApp },
    { name: 'ventana nombre de app', answers: apps, act: (page) => rename(page, 'Sellium') },
    {
      name: 'ventana nombre de pantalla',
      answers: apps,
      act: async (page) => {
        await inApp(page);
        await rename(page, 'Panel');
      },
    },
  ],
};
