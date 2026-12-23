// «Mi perfil»: the states of its screen besides the plain one (see ../states.mjs).
const ago = (days) => new Date(Date.now() - days * 86_400_000).toISOString();

const session = (id, device, address, days, current = false) => ({
  id,
  device,
  address,
  startedAt: ago(days + 1),
  lastSeenAt: ago(days),
  current,
});

const several = {
  '/sessions': () => ({
    sessions: [
      session('s1', 'Chrome en macOS', '181.45.120.33', 0, true),
      session('s2', 'Samsung Internet en Android', '2800:810:4a0:8d00:1c2b:3d4e:5f60:7a8b', 1),
      session('s3', null, null, 40),
    ],
  }),
};

const pending = {
  ...several,
  '/email-change': () => ({
    newEmail: 'mariafernanda.rodriguez@litoral.example.test',
    expiresAt: ago(-1),
  }),
};

const opens = (button, title) => async (page) => {
  await page.getByRole('button', { name: button, exact: typeof button === 'string' }).click();
  await page.getByRole('dialog', { name: title }).waitFor();
};

export default {
  '/account': [
    { name: 'varias sesiones', answers: several },
    { name: 'cambio pendiente', answers: pending },
    { name: 'ventana correo', act: opens('Cambiar correo', 'Cambiar correo') },
    {
      name: 'ventana correo con error',
      act: async (page) => {
        await opens('Cambiar correo', 'Cambiar correo')(page);
        await page.getByRole('button', { name: 'Enviar enlace' }).click();
        await page.getByRole('dialog').getByRole('alert').waitFor();
      },
    },
    {
      name: 'ventana clave',
      act: async (page) => {
        await opens('Cambiar contraseña', 'Cambiar contraseña')(page);
        await page.getByLabel('Nueva contraseña', { exact: true }).fill('Una-clave-larga-1');
      },
    },
    { name: 'cerrar las demas', answers: several, act: opens('Cerrar todas las demás', 'Cerrar todas las demás') },
    { name: 'cerrar esta', answers: several, act: opens('Cerrar la sesión actual', 'Cerrar esta sesión') },
  ],
};
