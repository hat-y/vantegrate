/**
 * Tests for `extractFirstJson` (src/custom/lib/arconte/promptJson.ts).
 *
 * The function's job is to find a JSON value embedded inside free-form prompt
 * text and return it parsed, or null if no valid JSON exists. It is the
 * foundation for making the Arconte "Estructura esperada" preview dynamic:
 * the schema comes from the prompt itself, not a separate constant.
 *
 * Cases we care about (and the order in which the extractor tries them):
 *   1. Empty / whitespace-only text → null.
 *   2. Markdown code fence with `json` lang or untagged → fenced content.
 *   3. First balanced `{...}` or `[...]` value in the prose.
 *   4. Strings containing braces or escaped quotes must not confuse the depth
 *      tracking.
 *   5. Malformed JSON → skip and look for the next candidate.
 *   6. No valid JSON anywhere → null.
 */

import { describe, it, expect } from 'vitest';
import { extractFirstJson } from '../promptJson';

describe('extractFirstJson', () => {
  it('returns null for empty string', () => {
    expect(extractFirstJson('')).toBeNull();
  });

  it('returns null for text without JSON', () => {
    expect(extractFirstJson('hello world')).toBeNull();
    expect(
      extractFirstJson('Sos un extractor de comprobantes fiscales. Respondé con JSON.'),
    ).toBeNull();
  });

  it('extracts a simple embedded object', () => {
    const text =
      'Respondé con este shape: {"tipo": "FACTURA_A", "numero": "123"} y nada más.';
    expect(extractFirstJson(text)).toEqual({ tipo: 'FACTURA_A', numero: '123' });
  });

  it('extracts JSON from a markdown code fence with json lang', () => {
    const text = 'Respondé con:\n```json\n{"foo": "bar"}\n```\nFin.';
    expect(extractFirstJson(text)).toEqual({ foo: 'bar' });
  });

  it('extracts JSON from an untagged code fence', () => {
    const text = 'Forma:\n```\n{"foo": "bar"}\n```';
    expect(extractFirstJson(text)).toEqual({ foo: 'bar' });
  });

  it('handles strings containing literal braces', () => {
    const text = '{"observaciones": "el item {123} está dañado"}';
    expect(extractFirstJson(text)).toEqual({
      observaciones: 'el item {123} está dañado',
    });
  });

  it('handles escaped quotes inside strings', () => {
    const text = '{"a": "b\\"c"}';
    expect(extractFirstJson(text)).toEqual({ a: 'b"c' });
  });

  it('handles nested objects', () => {
    const text = '{"emisor": {"cuit": "20123456780"}, "total": 100}';
    expect(extractFirstJson(text)).toEqual({
      emisor: { cuit: '20123456780' },
      total: 100,
    });
  });

  it('handles arrays at root', () => {
    expect(extractFirstJson('[1, 2, 3]')).toEqual([1, 2, 3]);
  });

  it('returns the first valid JSON when multiple candidates exist', () => {
    const text = '{"first": 1} y también {"second": 2}';
    expect(extractFirstJson(text)).toEqual({ first: 1 });
  });

  it('skips malformed JSON and finds the next valid one', () => {
    const text = '{not valid json} {"valid": true}';
    expect(extractFirstJson(text)).toEqual({ valid: true });
  });

  it('returns null when no valid JSON exists', () => {
    expect(extractFirstJson('{not json} also {broken')).toBeNull();
  });

  it('extracts from a realistic Arconte prompt', () => {
    const prompt = `Sos un extractor. Respondé SOLO con JSON, con esta forma:
{"tipo_comprobante":"FACTURA_A","numero":"","fecha_emision":"YYYY-MM-DD","emisor":{"razon_social":"","cuit":""}}
Reglas: transcribí todos los items.`;
    expect(extractFirstJson(prompt)).toEqual({
      tipo_comprobante: 'FACTURA_A',
      numero: '',
      fecha_emision: 'YYYY-MM-DD',
      emisor: { razon_social: '', cuit: '' },
    });
  });
});
