import type { LabTestDto, LabVerdict, LabVerdictReason } from '@vantegrate/api-types';

export const VERDICT_LABEL: Record<`${LabVerdict}`, string> = {
  'better': 'Conviene',
  'worse': 'No conviene',
  'no-difference': 'Sin diferencia comprobada',
  'undecided': 'Todavía no se puede decidir',
};

/** One sentence per reason; `margin` is the points of quality the test accepted to risk. */
export const REASON_TEXT: Record<`${LabVerdictReason}`, (margin: number) => string> = {
  'serious-failure': () =>
    'El modelo probado se equivoca en datos graves más que el de hoy. Se confirmó leyendo esas facturas varias veces más.',
  'loses-more': () => 'El modelo probado falla en bastantes más facturas de las que mejora.',
  'improve-group': () =>
    'Se usaron las facturas «Para mejorar»: sirven para ver qué falla. Para decidir, probá con las reservadas.',
  'not-finished': () =>
    'La prueba se cortó antes de terminar y no alcanza para decidir. Lo que quedó sin leer no cuenta como falla.',
  'connection-errors': () =>
    'Demasiadas lecturas no se pudieron hacer, y con las que quedaron no se puede decidir. Probá de nuevo.',
  'few-invoices': () =>
    'Se pudieron comparar menos de 30 facturas, y con tan pocas no se puede recomendar un cambio.',
  'wins-more': () =>
    'El modelo probado lee bien bastantes más facturas que el de hoy, y no sumó errores graves.',
  'cheaper': (margin) =>
    `Sale más barato o tarda menos, y no lee peor de lo que aceptás arriesgar (${margin} de cada 100 facturas).`,
  'serious-to-review': () =>
    'El modelo probado falló un dato grave que el de hoy no. Al repetir no se confirmó: miralo antes de cambiar. No quiere decir que sean iguales.',
  'not-proven': () =>
    'Con estas facturas no se pudo comprobar que uno sea mejor que el otro. No quiere decir que sean iguales.',
};

export const TEST_GROUP_LABEL: Record<string, string> = { improve: 'Para mejorar', reserved: 'Reservados' };

/** A verdict comes exactly when the status stops being `running`. */
export const isRunning = (test: LabTestDto) => !test.verdict;

export const progressOf = (test: LabTestDto) => `${test.readingsDone} de ${test.readingsTotal} lecturas`;
