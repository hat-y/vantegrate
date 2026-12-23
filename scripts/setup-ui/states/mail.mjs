// Mail: the states of its screens besides the plain one (see ../states.mjs). The demo has no
// mailbox: these answers only change inside the browser.
const MIB = 1024 * 1024;
const MESSAGES = '**/api/setup/email-mailboxes/*/messages';

const ago = (minutes) => new Date(Date.now() - minutes * 60_000).toISOString();
const reading = (extra) => ({
  enabled: true,
  host: 'imap.gmail.com',
  port: 993,
  folder: 'INBOX',
  credential: 'correo-compras',
  lastPolledAt: ago(2),
  ...extra,
});

const mailbox = (key, name, imap) => ({
  id: `sample-${key}`,
  key,
  name,
  purpose: 'arconte',
  ownAddress: `${key}@bravik.example.test`,
  aliasAddress: `entrada+bravik.${key}@correo.vantegrate.example.test`,
  maxAttachments: 10,
  maxAttachmentBytes: 4 * MIB,
  platformMaxAttachments: 10,
  platformMaxAttachmentBytes: 4 * MIB,
  imap: imap ?? { enabled: false, port: 993, folder: 'INBOX' },
});

const mail = (id, from, subject, minutes, extra) => ({
  id,
  receivedAt: ago(minutes),
  messageId: `<${id}@sample>`,
  from,
  subject,
  result: 'created',
  documentsCreated: 1,
  discarded: [],
  ...extra,
});

const EIGHT = [
  mailbox('compras', 'Compras', reading()),
  mailbox('administracion', 'Administración'),
  mailbox('funes', 'Sucursal Funes', reading({ lastError: 'No se pudo iniciar sesión.' })),
  mailbox('roldan', 'Sucursal Roldán'),
  mailbox('interior', 'Proveedores del interior de la provincia de Santa Fe'),
  mailbox('fletes', 'Fletes'),
  mailbox('servicios', 'Servicios'),
  // Reading switched off: it only receives what is forwarded to it.
  mailbox('viejas', 'Compras viejas', reading({ enabled: false, lastPolledAt: undefined })),
];

const MAILS = {
  'sample-compras': [
    mail('1', 'facturacion@distribuidoranorte.example.test', 'Factura A 0004-00000123', 20),
    mail('2', 'envios@transportesur.example.test', 'Remito 8841', 60 * 26, {
      documentsCreated: 2,
      discarded: [{ code: 'ARCONTE_FILE_TOO_LARGE', attachmentIndex: 3 }],
    }),
  ],
  'sample-administracion': [
    mail('3', 'ventas@papeleradellitoral.example.test', 'Lista de precios de enero', 60 * 28, {
      result: 'ignored',
      reason: 'NO_VALID_ATTACHMENTS',
      documentsCreated: 0,
    }),
  ],
  'sample-roldan': [
    mail('4', 'forwarding-noreply@google.com', 'Confirmación de reenvío de Gmail', 45, {
      result: 'ignored',
      reason: 'FORWARDING_CONFIRMATION',
      documentsCreated: 0,
      confirmationCode: '123456',
    }),
  ],
};

const boxes = (count) => () => ({
  mailboxes: EIGHT.slice(0, count),
  platformMaxAttachments: 10,
  platformMaxAttachmentBytes: 4 * MIB,
});

const credentials = () => ({
  credentials: [
    { provider: 'correo-compras', label: 'Correo de compras', configured: true, authType: 'basic', username: 'compras@bravik.example.test', last4: 'abcd' },
  ],
});

/** Serves the mails of the sample mailboxes, loads the page again and then goes where `then` says. */
const withMails = (then) => async (page) => {
  await page.unroute(MESSAGES);
  await page.route(MESSAGES, (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const id = new URL(route.request().url()).pathname.split('/').at(-2);
    return route.fulfill({ json: { messages: MAILS[id] ?? [] } });
  });
  await page.reload();
  await page.getByRole('button', { name: /^Abrir casilla/ }).first().waitFor();
  await then?.(page);
};

const open = async (page) => {
  await page.getByRole('button', { name: 'Abrir casilla Compras', exact: true }).click();
  await page.getByRole('button', { name: /Archivos por correo/ }).waitFor();
};

const inMailbox = (name) =>
  withMails(async (page) => {
    await open(page);
    await page.getByRole('button', { name }).first().click();
    await page.getByRole('dialog').waitFor();
  });

const state = (name, count, act) => ({
  name,
  answers: { '/email-mailboxes': boxes(count), '/external-credentials': credentials },
  act,
});

export default {
  '/setup/administracion/correo': [
    state('2 casillas', 2, withMails()),
    state('8 casillas', 8, withMails()),
    state('casilla', 8, withMails(open)),
    state(
      'ventana nueva',
      2,
      withMails(async (page) => {
        await page.getByRole('button', { name: 'Nueva casilla' }).click();
        await page.getByRole('dialog').waitFor();
      }),
    ),
    state('ventana editar', 8, inMailbox(/Archivos por correo/)),
    state('ventana leer el correo', 8, inMailbox(/Leer el correo directamente/)),
    state('ventana reenviar', 8, inMailbox(/Cómo reenviar/)),
    state('ventana ultimos correos', 8, inMailbox('Ver todos')),
    state('ventana eliminar', 8, inMailbox('Eliminar casilla')),
  ],
};
