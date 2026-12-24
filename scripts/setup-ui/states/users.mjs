// People: the states of its screens besides the plain one (see ../states.mjs).
const LONG = 'María Fernanda de los Ángeles Rodríguez Etcheverry';

const person = (id, displayName, email, isActive = true) => ({
  id,
  email,
  displayName,
  isActive,
  createdAt: '2026-03-15T12:00:00Z',
  lastLoginAt: isActive ? '2025-03-15T12:00:00Z' : null,
});

const longList = {
  '/users': (body) => ({
    users: [
      ...body.users,
      person('sample-1', LONG, 'mariafernanda.rodriguez@litoral.example.test'),
      person('sample-2', 'Juan', 'juan@bravik.example.test', false),
    ],
  }),
  '/permission-sets': (sets) =>
    sets.map((set) => ({ ...set, description: 'Atiende el chat, carga y corrige pedidos, clientes y productos de la zona norte' })),
};

/** Opens the first person of the list. */
async function detail(page) {
  await page.getByRole('button', { name: /^Abrir a / }).first().click();
  await page.getByRole('heading', { name: 'Permisos asignados' }).waitFor();
}

const opens = (title, ...presses) => async (page) => {
  if (title !== 'Nuevo usuario') await detail(page);
  for (const name of presses) await page.getByRole('button', { name, exact: typeof name === 'string' }).click();
  await page.getByRole('dialog', { name: title }).waitFor();
};

export default {
  '/setup/administracion/users': [
    { name: 'nombres largos', answers: longList },
    { name: 'ficha', act: detail },
    {
      name: 'ficha con nombre largo',
      answers: longList,
      act: async (page) => {
        await page.getByRole('button', { name: `Abrir a ${LONG}` }).click();
        await page.getByRole('heading', { name: 'Permisos asignados' }).waitFor();
      },
    },
    {
      name: 'ficha en detalle',
      act: async (page) => {
        await detail(page);
        await page.getByRole('button', { name: 'Ver detalle' }).click();
      },
    },
    { name: 'ventana nuevo usuario', answers: longList, act: opens('Nuevo usuario', 'Nuevo usuario') },
    { name: 'ventana asignar', act: opens('Asignar permisos', 'Asignar conjunto o grupo') },
    { name: 'ventana cambiar correo', act: opens('Cambiar correo', 'Cambiar correo') },
    { name: 'ventana editar nombre', act: opens('Editar nombre', /^Editar nombre de /) },
    { name: 'ventana foto', act: opens('Cambiar foto', /^Cambiar foto de /) },
    {
      name: 'ventana foto con imagen elegida',
      act: async (page) => {
        await opens('Cambiar foto', /^Cambiar foto de /)(page);
        await page.getByRole('dialog').locator('input[type=file]').setInputFiles({
          name: 'foto.png',
          mimeType: 'image/png',
          // One grey pixel: enough to draw the preview and the zoom; nothing is uploaded.
          buffer: Buffer.from(
            'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGNoAAAAggCBd81ytgAAAABJRU5ErkJggg==',
            'base64',
          ),
        });
        await page.getByRole('application').waitFor();
      },
    },
  ],
};
