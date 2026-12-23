// Arconte: the states of its screens besides the plain one (see ../states.mjs). The demo has no
// documents: these answers only change inside the browser.
const ago = (hours) => new Date(Date.now() - hours * 3_600_000).toISOString();

const insights = (body) => ({
  ...body,
  granularity: 'day',
  received: 1248,
  read: 1200,
  untouched: 862,
  waiting: 15,
  failed: 8,
  averageSeconds: '18.4',
  series: Array.from({ length: 30 }, (_, i) => ({ key: ago((29 - i) * 24).slice(0, 10), total: (i * 7) % 9 })),
  byStatus: [
    { key: 'approved', total: 1180 },
    { key: 'review', total: 15 },
    { key: 'error', total: 8 },
    { key: 'processing', total: 45 },
  ],
  bySource: [
    { key: 'upload', total: 0 },
    { key: 'email', total: 931 },
    { key: 'whatsapp', total: 317 },
  ],
});

const document = (id, source, hours, supplierName, label) => ({
  id,
  code: `ARC-00000${id}`,
  source,
  documentType: 'Factura',
  letter: 'A',
  pointOfSale: '0004',
  documentNumber: `0000012${id}`,
  supplierName,
  alerts: [{ code: 'sample', level: 'warn', label, message: label }],
  createdAt: ago(hours),
});

const documents = (body) => ({
  ...body,
  documents: [
    document(1, 'email', 1, 'Distribuidora de Alimentos del Litoral S.R.L.', 'Total mucho más alto que lo habitual'),
    document(2, 'whatsapp', 26, 'Papelera del Litoral', 'Subió el precio unitario'),
    document(3, 'upload', 90, 'Transporte Sur S.R.L.', 'Vence en 5 días'),
  ],
});

const data = { name: 'con documentos', answers: { '/insights': insights, '/documents': documents } };

const off = {
  name: 'código fiscal apagado',
  answers: { '/settings': (body) => ({ ...body, features: { ...body.features, FiscalCode: false } }) },
};

// Changes one switch and leaves: the warning opens and nothing is saved.
const leaving = {
  name: 'salir sin guardar',
  act: async (page) => {
    await page.getByRole('switch').first().click();
    await page.locator('a[href^="/setup"]:visible').first().click();
    await page.getByRole('dialog').waitFor();
  },
};

export default {
  '/setup/arconte/resumen': [data],
  '/setup/arconte/canales': [data, leaving],
  '/setup/arconte/lectura': [data, off],
  '/setup/arconte/alertas': [data],
};
