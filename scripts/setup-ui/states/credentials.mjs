// External credentials: the states of its screens besides the plain one (see ../states.mjs).
// The demo stores none, so every answer is made up here.
const entry = (provider, label, rest) => ({ provider, label, configured: true, authType: 'bearer', last4: 'a1b2', updatedAt: '2026-12-10T15:00:00Z', ...rest });

const credentials = [
  entry('openrouter', 'Modelos de IA', { baseUrl: 'https://openrouter.ai/api/v1', validatedAt: '2026-12-01T15:00:00Z' }),
  entry('correo_compras', 'Correo de compras', { authType: 'basic', username: 'compras@bravik.example.test' }),
  entry('sistema_de_gestion_de_la_empresa', 'Sistema de gestión de la distribuidora del Litoral', { authType: 'header', headerName: 'X-API-Key', baseUrl: 'https://api.bravik.example.test/v1' }),
  entry('meta_cloud_access_token', 'Meta WhatsApp: token de acceso', {}),
];

const answers = {
  '/external-credentials': () => ({ credentials }),
  '/email-mailboxes': (body) => ({ ...body, mailboxes: [{ id: 'sample-1', key: 'compras', name: 'Compras', purpose: 'arconte', imap: { enabled: true, credential: 'correo_compras' } }] }),
};

const open = (name) => (page) => page.getByRole('link', { name }).click();
const press = (page, name) => page.getByRole('button', { name, exact: true }).click();
const ERP = 'Sistema de gestión de la distribuidora del Litoral';
const then = (name, window) => async (page) => {
  await open(name)(page);
  await press(page, window);
  await page.getByRole('dialog').waitFor();
};

const state = (name, act) => ({ name, answers, act });

export default {
  '/setup/administracion/credenciales-externas': [
    state('con credenciales'),
    state('una con casilla', open('Correo de compras')),
    state('una de modelos', open('Modelos de IA')),
    state('una con dirección', open(ERP)),
    state('una del canal', open('Meta WhatsApp: token de acceso')),
    state('ventana nueva', async (page) => {
      await press(page, 'Nueva credencial');
      await page.getByRole('dialog').waitFor();
    }),
    state('ventana editar', then(ERP, 'Editar credencial')),
    state('ventana quitar', then(ERP, 'Quitar')),
  ],
};
