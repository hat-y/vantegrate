import { describe, expect, it } from 'vitest';
import {
  CONSOLE_VIEWS,
  NO_FILTERS,
  activeFilterCount,
  chipText,
  arconteListParams,
  sourceMessageId,
  statusLabel,
  threadCards,
  viewCount,
} from '../console';
import type { ArconteConsoleCounts, ArconteDocument } from '../contract';

const doc = (over: Partial<ArconteDocument>) => ({ id: 'd1', code: 'ARC-000147', status: 'review', ...over }) as ArconteDocument;

describe('console model', () => {
  it('names the views like the mockup and reads each count from the API counts', () => {
    expect(CONSOLE_VIEWS.map((v) => v.label)).toEqual([
      'Todas con documentos',
      'Para revisar',
      'Con error',
      'Listas para exportar',
      'Mías',
      'Exportadas',
    ]);
    const counts: ArconteConsoleCounts = { all: 6, review: 3, error: 1, approved: 2, mine: 4, exported: 5 };
    expect(CONSOLE_VIEWS.map((v) => viewCount(v.key, counts))).toEqual([6, 3, 1, 2, 4, 5]);
  });

  it('writes the chip of a row as code and status', () => {
    expect(chipText({ code: 'ARC-000147', status: 'review' })).toBe('ARC-000147 · En revisión');
    expect(chipText({ code: 'ARC-000149', status: 'error' })).toBe('ARC-000149 · Con error');
    expect(statusLabel('approved')).toBe('Aprobado');
  });

  it('asks the chat list for the Arconte scope and only the filters that are on', () => {
    expect(arconteListParams('all', NO_FILTERS)).toEqual({ scope: 'arconte' });
    expect(arconteListParams('review', { canal: 'Whatsapp', estado: 'error', proveedor: ' Pampa ' })).toEqual({
      scope: 'arconte',
      view: 'review',
      channel: 'Whatsapp',
      estado: 'error',
      proveedor: 'Pampa',
    });
    expect(activeFilterCount({ ...NO_FILTERS, canal: 'Web', proveedor: '  ' })).toBe(1);
  });

  it('puts the card right after the message that carried the document', () => {
    expect(sourceMessageId(doc({ sourceReference: 'conv:m2' }))).toBe('m2');
    expect(sourceMessageId(doc({}))).toBeNull();
    const { byMessage, loose } = threadCards(
      ['m1', 'm2', 'm3'],
      [doc({ id: 'a', sourceReference: 'c:m2' }), doc({ id: 'b', sourceReference: 'c:older' }), doc({ id: 'c' })],
    );
    expect([...byMessage.entries()].map(([id, docs]) => [id, docs.map((d) => d.id)])).toEqual([['m2', ['a']]]);
    // A card whose message is not in the loaded page (or that has none) closes the thread.
    expect(loose.map((d) => d.id)).toEqual(['b', 'c']);
  });
});
