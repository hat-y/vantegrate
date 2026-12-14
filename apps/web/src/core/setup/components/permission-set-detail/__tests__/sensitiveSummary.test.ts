import { describe, expect, it } from 'vitest';
import type { Summary } from '../model';
import { sensitiveSentences } from '../presentation/sensitiveSummary';

const line = (title: string, parts: Array<[string, boolean]>) => ({
  title,
  parts: parts.map(([text, sensitive]) => ({ text, sensitive })),
  text: '',
});
const summary = (can: Summary['can']): Summary => ({ can, cannot: [], sensitive: [] });
const ALL: Array<[string, boolean]> = [
  ['ver', false],
  ['eliminar', true],
  ['ver los de todos', true],
  ['modificar los de todos', true],
];

describe('sensitiveSentences', () => {
  it('groups the objects that share the same sensitive kinds in one sentence', () => {
    const out = sensitiveSentences(
      summary(['Categoría', 'Cliente', 'Pedido', 'Producto'].map((o) => line(o, ALL))),
    );
    expect(out.sentences).toEqual([
      'Puede borrar registros y ver o modificar los de otras personas en Categoría, Cliente, Pedido y Producto.',
    ]);
    expect(out.target).toBe('datos');
  });

  it('writes a sentence per different combination', () => {
    const out = sensitiveSentences(
      summary([
        line('Pedido', [['eliminar', true]]),
        line('Cliente', [['ver los de todos', true]]),
        line('Producto', [['eliminar', true]]),
      ]),
    );
    expect(out.sentences).toEqual([
      'Puede borrar registros en Pedido y Producto.',
      'Puede ver los de otras personas en Cliente.',
    ]);
  });

  it('describes irreversible VantiOS actions apart and points to Apps y acciones', () => {
    const out = sensitiveSentences(
      summary([line('VantiOS', [['confirmar pedido', false], ['aprobar documento', true]])]),
    );
    expect(out.sentences).toEqual([
      'En VantiOS puede hacer acciones que no se pueden deshacer: aprobar documento.',
    ]);
    expect(out.target).toBe('apps');
  });

  it('is empty when nothing is sensitive', () => {
    expect(sensitiveSentences(summary([line('Pedido', [['ver', false]])]))).toEqual({ sentences: [], target: null });
  });

  it('names the sensitive actions of an app in its own sentence, apart from VantiOS', () => {
    const out = sensitiveSentences(
      summary([
        line('Arconte', [['ver documentos', false], ['aprobar facturas', true], ['exportar facturas aprobadas', true]]),
        line('VantiOS', [['cancelar pedido', true]]),
      ]),
    );
    expect(out.sentences).toEqual([
      'En Arconte puede aprobar facturas y exportar facturas aprobadas.',
      'En VantiOS puede hacer acciones que no se pueden deshacer: cancelar pedido.',
    ]);
    expect(out.target).toBe('apps');
  });
});
