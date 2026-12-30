import { describe, expect, it } from 'vitest';
import { diffRules, summarizeRules, type Segment } from '../instructionsDiff';

const TODAY = [
  '- El proveedor es quien EMITE el comprobante.',
  '- "moneda" es el código ISO. El signo "$" solo es ARS.',
  '- El CUIT tiene 11 dígitos.',
].join('\n');

const [SUPPLIER, CURRENCY, CUIT] = TODAY.split('\n');
const text = (segments: Segment[] | undefined) => segments?.map((s) => s.text).join('');
const marked = (segments: Segment[] | undefined, mark: string) =>
  segments?.filter((s) => s.mark === mark).map((s) => s.text.trim());

describe('qué cambia entre las reglas de hoy y una versión', () => {
  it('finds nothing in the same text, whatever the blank lines and the line ends', () => {
    const windows = `\r\n${SUPPLIER}  \r\n\r\n${CURRENCY}\r\n   \r\n${CUIT}\r\n`;
    for (const version of [TODAY, windows]) {
      expect(diffRules(TODAY, version)).toEqual({ changes: [], reordered: false });
      expect(summarizeRules(diffRules(TODAY, version))).toBe('Igual a las de hoy');
    }
  });

  it('shows an added rule', () => {
    const diff = diffRules(TODAY, `${TODAY}\n- Los sellos no cuentan.`);
    expect(diff.changes.map((c) => [c.kind, text(c.before), text(c.after)])).toEqual([
      ['added', undefined, '- Los sellos no cuentan.'],
    ]);
    expect(marked(diff.changes[0].after, 'added')).toEqual(['- Los sellos no cuentan.']);
    expect(summarizeRules(diff)).toBe('1 regla agregada');
  });

  it('shows what a removed rule said', () => {
    const diff = diffRules(TODAY, `${SUPPLIER}\n${CURRENCY}`);
    expect(diff.changes.map((c) => [c.kind, text(c.before), text(c.after)])).toEqual([['removed', CUIT, undefined]]);
    expect(marked(diff.changes[0].before, 'removed')).toEqual([CUIT]);
    expect(summarizeRules(diff)).toBe('1 regla borrada');
  });

  it('shows an edited rule once, with the words added and the words removed', () => {
    const diff = diffRules(TODAY, TODAY.replace('solo es ARS.', 'es siempre ARS. Aunque diga dólares.'));
    expect(diff.changes).toHaveLength(1);
    const [change] = diff.changes;
    expect(change.kind).toBe('edited');
    expect(change.datum).toBe('moneda');
    expect(text(change.before)).toBe(CURRENCY);
    expect(marked(change.before, 'removed')).toEqual(['solo']);
    expect(marked(change.after, 'added')).toEqual(['siempre', 'Aunque diga dólares.']);
    expect(summarizeRules(diff)).toBe('Cambia «moneda»');
  });

  it('counts when there is more than one, and names no datum the text does not carry', () => {
    const version = [SUPPLIER.replace('EMITE', 'FIRMA'), CURRENCY.replace('solo', 'siempre'), '- Otra cosa distinta.'];
    const diff = diffRules(TODAY, version.join('\n'));
    expect(summarizeRules(diff)).toBe('2 reglas cambiadas · 1 agregada · 1 borrada');
    expect(summarizeRules(diffRules(TODAY, TODAY.replace('EMITE', 'FIRMA')))).toBe('1 regla cambiada');
    // A sign in quotes inside a sentence is not the name of a datum.
    const dollar = diffRules('- El signo "$" es ARS.', '- El signo "$" es USD.');
    expect(summarizeRules(dollar)).toBe('1 regla cambiada');
  });

  it('says that only the order changed', () => {
    const diff = diffRules(TODAY, [CUIT, SUPPLIER, CURRENCY].join('\n'));
    expect(diff).toEqual({ changes: [], reordered: true });
    expect(summarizeRules(diff)).toBe('Mismas reglas en otro orden');
    const both = diffRules(TODAY, [CUIT, SUPPLIER, CURRENCY, '- Nueva.'].join('\n'));
    expect(summarizeRules(both)).toBe('1 regla agregada · otro orden');
  });

  it('counts each copy of a repeated rule', () => {
    const twice = `${TODAY}\n${CUIT}`;
    expect(diffRules(TODAY, twice).changes.map((c) => c.kind)).toEqual(['added']);
    expect(diffRules(twice, TODAY).changes.map((c) => c.kind)).toEqual(['removed']);
    expect(diffRules(twice, twice)).toEqual({ changes: [], reordered: false });
  });

  // No time is measured: a quadratic pass over these would not end within the time of a test.
  it('takes 20.000 characters in one rule or in thousands', () => {
    const many = Array.from({ length: 5000 }, (_, i) => `- ${i % 10}`).join('\n');
    expect(diffRules(TODAY, many).changes.length).toBeGreaterThan(4000);
    const long = `- ${'a '.repeat(9999)}`;
    expect(diffRules(long, `${long}b`).changes).toHaveLength(1);
    expect(diffRules(TODAY, long).changes.length).toBeGreaterThan(0);
  });
});
