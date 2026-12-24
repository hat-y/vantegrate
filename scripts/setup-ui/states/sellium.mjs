// Sellium: the states of its screens besides the plain one (see ../states.mjs). The demo has no
// chats, no folders and no assistant: these answers only change inside the browser.
import { withChats } from './month.mjs';

const LONG = 'Proveedores del interior de la provincia de Santa Fe y alrededores';
const DATE = '2026-01-01T00:00:00.000Z';

const folder = (id, label, sortOrder, conversationCount, archivedAt = null) => ({
  id,
  key: id,
  label,
  sortOrder,
  conversationCount,
  archivedAt,
  createdAt: DATE,
  updatedAt: DATE,
});
const FOLDERS = [
  folder('ventas', 'Ventas', 1, 9),
  folder('soporte', 'Soporte', 2, 4),
  folder('interior', LONG, 3, 128),
  folder('vieja', 'Campaña de invierno', 4, 0, DATE),
];
const rule = (id, name, folderId, priority, match) => ({
  id,
  name,
  folderId,
  priority,
  enabled: true,
  createdAt: DATE,
  updatedAt: DATE,
  ...match,
});
const RULES = [
  rule('r1', 'Si llega por correo', 'interior', 5, { matchChannel: 'Email' }),
  rule('r2', 'Si pide una persona y todavía está abierta', 'soporte', 1, { matchNeedsHuman: true, matchIsClosed: false }),
];

const summary = {
  '/panel': () => ({
    chat: { mine: 2, unassigned: 6, assigned: 16, needsHuman: 4, withAgent: 9, unread: 7, open: 22 },
    ordersToConfirm: 3,
    customersTotal: 1248,
    productsActive: 312,
    lowStockProducts: { count: 5, items: [] },
  }),
  '/chat-folders': () => ({ folders: FOLDERS, unfiledCount: 6 }),
  '/chat-month': withChats,
};

const version = (number, status) => ({
  id: `sample-${number}`,
  tenantId: 'bravik',
  botId: 'bravik-web',
  status,
  version: number,
  templateMarkdown: 'Sos {{assistant.name}}. Respondé sobre pedidos, envíos y precios.',
  assistantConfig: {
    identity: { name: 'Asistente de ventas de Distribuidora del Litoral', role: 'Asistente comercial' },
    communication: {
      language: 'es-AR',
      formality: 'cercano-profesional',
      regionalStyle: 'rioplatense suave',
      verbosity: 'breve',
      technicalLevel: 'intermedio',
      emojiPolicy: 'emojis mínimos',
    },
    conversation: { askNamePolicy: 'once_if_unknown' },
    commercial: { primaryCta: '¿Te armo un pedido?' },
  },
  createdAt: DATE,
  updatedAt: DATE,
  publishedAt: null,
  createdBy: 'admin',
  updatedBy: 'admin',
  approvedBy: null,
});

/**
 * Those two pages get their data from the server: the sample replaces their props when the app
 * navigates to them again, inside the browser. Nothing is written.
 */
const withProps = (from, props, then) => async (page) => {
  const { pathname } = new URL(page.url());
  const match = (url) => url.pathname === pathname;
  await page.route(match, async (route) => {
    const response = await route.fetch();
    const body = (await response.text()).replace(JSON.stringify(from).slice(1, -1), JSON.stringify(props).slice(1, -1));
    await route.fulfill({ response, body });
  });
  await page.evaluate(() => window.next.router.push('/setup/sellium/resumen'));
  await page.waitForURL((url) => url.pathname === '/setup/sellium/resumen');
  await page.evaluate((to) => window.next.router.push(to), pathname);
  await page.waitForURL(match);
  await then?.(page);
  await page.unroute(match);
};

const inFolders = (then) =>
  withProps(
    { initialFolders: [], initialRules: [], unfiledCount: 0 },
    { initialFolders: FOLDERS, initialRules: RULES, unfiledCount: 6 },
    async (page) => {
      await page.getByRole('button', { name: 'Agregar carpeta' }).waitFor();
      await then?.(page);
    },
  );

const open = (name) => (page) => page.getByRole('button', { name, exact: true }).click();

const rowMenu = (row, action) => async (page) => {
  await page.getByRole('button', { name: `Acciones de «${row}»` }).click();
  await page.getByRole('menuitem', { name: action }).click();
};

const inAssistant = (versions, then) =>
  withProps({ notConfigured: true }, { initialItems: versions }, async (page) => {
    await page.getByRole('heading', { name: 'Probar una conversación' }).waitFor();
    await then?.(page);
  });

const DRAFT = [version(3, 'draft'), version(2, 'published'), version(1, 'archived')];

const rows = async (page) => {
  for (const summary of await page.locator('main summary').all()) await summary.click();
};

export default {
  '/setup/sellium/resumen': [{ name: 'con datos', answers: summary }],
  '/setup/administracion/carpetas': [
    { name: 'con datos', act: inFolders() },
    { name: 'ventana carpeta nueva', act: inFolders(open('Agregar carpeta')) },
    { name: 'ventana renombrar', act: inFolders(rowMenu(LONG, 'Renombrar')) },
    { name: 'ventana regla nueva', act: inFolders(open('Agregar regla')) },
  ],
  '/setup/agentes/general': [
    { name: 'borrador', act: inAssistant(DRAFT) },
    { name: 'borrador abierto', act: inAssistant(DRAFT, rows) },
    { name: 'publicada abierta', act: inAssistant([version(2, 'published')], rows) },
    { name: 'ventana probar', act: inAssistant(DRAFT, open('Probar en chat')) },
    { name: 'ventana probar real', act: inAssistant(DRAFT, open('Probar en chat real')) },
  ],
};
