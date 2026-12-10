import { describe, expect, it } from 'vitest';
import { humanizeErrorCode } from './errorCopy';

describe('humanizeErrorCode (codes Rust emits)', () => {
  const cases: Array<[string, string]> = [
    ['READ_ONLY_FIELD', 'Este campo es de solo lectura y no se puede modificar.'],
    ['UNKNOWN_FIELD', 'Se envió un campo que no existe en este objeto.'],
    ['EMPTY_PATCH', 'No hay cambios para guardar.'],
    ['INVALID_FILTER_KEY', 'El filtro usa un campo que no existe o no se puede filtrar.'],
    ['FIELD_PERMISSION', 'No tenés permiso para este campo.'],
    ['PRECONDITION_FAILED', 'La vista cambió desde que la abriste. Recargá e intentá de nuevo.'],
    ['VIEW_LIMIT_REACHED', 'Alcanzaste el máximo de vistas guardadas para este objeto.'],
  ];
  it.each(cases)('%s maps to Spanish copy', (code, copy) => {
    expect(humanizeErrorCode(code)).toBe(copy);
  });

  it('unknown codes keep the generic fallback', () => {
    expect(humanizeErrorCode('NOPE')).toBe('Ocurrió un error. Intentá de nuevo.');
  });
});
