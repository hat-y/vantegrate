import type { LabTestDto, LabVerdict, LabVerdictReason } from '@vantegrate/api-types';

const VERDICT_LABEL: Record<`${LabVerdict}`, string> = {
  'better': 'Conviene',
  'worse': 'No conviene',
  'no-difference': 'Sin diferencia comprobada',
  'undecided': 'Todavía no se puede decidir',
};

// The server is deployed first: it may send a verdict or a reason this page does not know.
export const verdictLabel = (verdict: `${LabVerdict}`): string => VERDICT_LABEL[verdict] ?? 'Resultado nuevo';

export const reasonText = (reason: `${LabVerdictReason}`, margin: number, instructions?: boolean): string =>
  (instructions ? INSTRUCTIONS_REASON[reason]?.(margin) : undefined) ??
  REASON_TEXT[reason]?.(margin) ??
  'Esta pantalla todavía no sabe explicar este resultado. Actualizá la página.';

/** What is said of a model, said of a version of the rules. */
const INSTRUCTIONS_REASON: Partial<Record<`${LabVerdictReason}`, (margin: number) => string>> = {
  'serious-failure': () =>
    'En algunas facturas, esta versión se equivoca en datos graves más que las de hoy. Se confirmó leyéndolas varias veces más.',
  'loses-more': () => 'Esta versión falla en bastantes más facturas de las que mejora.',
  'wins-more': () => 'Lee bien bastantes más facturas que las de hoy.',
  'cheaper': (margin) =>
    `Sale más barata o tarda menos, y no lee peor de lo que aceptás arriesgar (${margin} de cada 100 facturas).`,
  'serious-to-review': () =>
    'En algunas facturas, esta versión tuvo errores graves más veces que las de hoy, pero no alcanza para confirmarlo. Miralas antes de cambiar.',
  'not-proven': () =>
    'Con estas facturas no se pudo comprobar que una sea mejor que la otra. No quiere decir que sean iguales.',
};

/** One sentence per reason; `margin` is the points of quality the test accepted to risk. */
const REASON_TEXT: Record<`${LabVerdictReason}`, (margin: number) => string> = {
  'serious-failure': () =>
    'En algunas facturas, el modelo probado se equivoca en datos graves más que el de hoy. Se confirmó leyéndolas varias veces más.',
  'loses-more': () => 'El modelo probado falla en bastantes más facturas de las que mejora.',
  'picked-cases': () =>
    'Se probó con facturas elegidas, y elegirlas cambia el resultado: sirve para ver qué falla. Para recomendar un cambio, probá con todas las «Para decidir».',
  'key-unavailable': () => 'La clave que paga las pruebas dejó de funcionar y la prueba se cortó antes de terminar.',
  'improve-group': () =>
    'Se usaron las facturas «Para ajustar»: sirven para ver qué falla. Para recomendar un cambio, probá con las «Para decidir».',
  'not-finished': () =>
    'La prueba se cortó antes de terminar y no alcanza para decidir. Lo que quedó sin leer no cuenta como falla.',
  'connection-errors': () =>
    'Demasiadas lecturas no se pudieron hacer, y con las que quedaron no se puede decidir. Probá de nuevo.',
  'few-invoices': () =>
    'Se pudieron comparar menos de 30 facturas, y con tan pocas no se puede recomendar un cambio.',
  'wins-more': () =>
    'El modelo probado lee bien bastantes más facturas que el de hoy.',
  'cheaper': (margin) =>
    `Sale más barato o tarda menos, y no lee peor de lo que aceptás arriesgar (${margin} de cada 100 facturas).`,
  'serious-to-review': () =>
    'En algunas facturas, el modelo probado tuvo errores graves más veces que el de hoy, pero no alcanza para confirmarlo. Miralas antes de cambiar.',
  'not-proven': () =>
    'Con estas facturas no se pudo comprobar que uno sea mejor que el otro. No quiere decir que sean iguales.',
};

export const TEST_GROUP_LABEL: Record<string, string> = { improve: 'Para ajustar', reserved: 'Para decidir' };

/** Which cases a test read, as the list says it. */
export const casesLabel = (test: LabTestDto) =>
  test.casesFrom === 'failed'
    ? 'Las que fallaron'
    : test.casesFrom === 'chosen'
      ? 'Elegidas'
      : TEST_GROUP_LABEL[test.group!];

/** The same, over the result. */
export const casesHeadline = (test: LabTestDto) =>
  test.casesFrom === 'failed'
    ? 'facturas que habían fallado'
    : test.casesFrom === 'chosen'
      ? 'facturas elegidas'
      : `facturas «${TEST_GROUP_LABEL[test.group!]}»`;

/** A verdict comes exactly when the status stops being `running`. */
export const isRunning = (test: LabTestDto) => !test.verdict;

export const progressOf = (test: LabTestDto) => `${test.readingsDone} de ${test.readingsTotal} lecturas`;

const CHIP_TONE: Record<string, string> = {
  better: 'border-status-success/30 bg-status-success-soft text-status-success',
  worse: 'border-status-danger/30 bg-status-danger-soft text-status-danger',
};
const PLAIN_TONE = 'border-border-subtle bg-surface-alt text-text-main';

export const chipStyle = (verdict: string | undefined) =>
  `inline-block rounded-full border px-2 py-0.5 text-xs font-semibold ${CHIP_TONE[verdict ?? ''] ?? PLAIN_TONE}`;
