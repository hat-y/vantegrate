// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { FieldDefinition } from '@/custom/types/customObjects';
import { humanizeErrorCode, humanizeIssue } from '@/custom/lib/errors/errorCopy';

function makeField(overrides: Partial<FieldDefinition> = {}): FieldDefinition {
  return {
    id: 'f-1',
    objectId: 'obj-1',
    apiName: 'testField',
    label: 'Test Field',
    kind: 'text',
    required: false,
    isUnique: false,
    defaultValue: null,
    config: {},
    isIndexed: false,
    isActive: true,
    displayOrder: 1,
    version: 1,
    createdAt: '2024-01-01T00:00:00.000Z',
    updatedAt: '2024-01-01T00:00:00.000Z',
    ...overrides,
  };
}

describe('humanizeErrorCode', () => {
  it.each([
    ['VALIDATION', 'Revisá los datos ingresados.'],
    ['VALIDATION_ERROR', 'Revisá los datos ingresados.'],
    ['CUSTOMER_NOT_FOUND', 'No se encontró el cliente.'],
    ['PRODUCT_NOT_FOUND', 'No se encontró el producto.'],
    ['LOOKUP_TARGET_MISSING', 'El registro relacionado no existe o está inactivo.'],
    ['SCHEMA_VALIDATION', 'La respuesta del servidor no tiene un formato válido.'],
    ['RESERVED_FIELD', 'Este campo está reservado y no se puede modificar.'],
    ['OBJECT_NOT_FOUND', 'No se encontró el objeto solicitado.'],
    ['RECORD_NOT_FOUND', 'No se encontró el registro solicitado.'],
    ['STOCK_INSUFFICIENT', 'No hay stock suficiente para confirmar el pedido.'],
    [
      'INVALID_STATE_TRANSITION',
      'Ese cambio de estado no es válido para este pedido.',
    ],
    ['PROMOTED_COLUMN_PENDING', 'Este campo todavía está terminando de configurarse.'],
  ])('maps %s to Spanish copy', (code, expected) => {
    expect(humanizeErrorCode(code)).toBe(expected);
  });

  it('uses the safe fallback for an unknown code', () => {
    expect(humanizeErrorCode('SOMETHING_ELSE')).toBe('Ocurrió un error. Intentá de nuevo.');
  });
});

describe('humanizeIssue', () => {
  const fields = [makeField({ apiName: 'qty', label: 'Cantidad' })];

  it.each([
    ['invalid input: expected number, received string', 'debe ser un número'],
    ['invalid input: expected date, received string', 'debe ser una fecha válida'],
    ['invalid input: expected boolean, received string', 'debe ser sí o no'],
    ['value must be one of: borrador, confirmado', 'seleccioná una opción válida'],
    ['required', 'este campo es obligatorio'],
  ])('maps the backend phrase %s', (message, suffix) => {
    expect(humanizeIssue({ path: 'qty', message }, fields)).toBe(`Cantidad: ${suffix}`);
  });

  it('uses the safe fallback for an unknown phrase', () => {
    expect(humanizeIssue({ path: 'qty', message: 'must be positive' }, fields)).toBe(
      'Cantidad: revisá el valor ingresado',
    );
  });

  it('resolves nested paths, falls back to raw paths, and omits empty labels', () => {
    expect(humanizeIssue({ path: 'data.qty', message: 'required' }, fields)).toBe(
      'Cantidad: este campo es obligatorio',
    );
    expect(humanizeIssue({ path: 'data.missing', message: 'required' }, fields)).toBe(
      'data.missing: este campo es obligatorio',
    );
    expect(humanizeIssue({ path: '', message: 'required' }, fields)).toBe(
      'este campo es obligatorio',
    );
  });

  it('renders the resolved label and suffix in the label: suffix format', () => {
    expect(
      humanizeIssue(
        { path: 'qty', message: 'invalid input: expected number, received string' },
        fields,
      ),
    ).toBe('Cantidad: debe ser un número');
  });

  it('matches known phrases case-insensitively', () => {
    expect(
      humanizeIssue(
        { path: 'qty', message: 'INVALID INPUT: EXPECTED NUMBER, RECEIVED STRING' },
        fields,
      ),
    ).toBe('Cantidad: debe ser un número');
  });
});
