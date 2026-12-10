import { describe, expect, it } from 'vitest';
import {
  CONSOLE_VIEWS,
  NO_FILTERS,
  activeFilterCount,
  chipText,
  consoleQuery,
  sourceMessageId,
  statusLabel,
  threadEntries,
  viewCount,
} from '../console';
import type { ArconteConsoleCounts, ArconteDocument, ChatMessageDto } from '../contract';

const doc = (over: Partial<ArconteDocument>) => ({ id: 'd1', code: 'ARC-000147', status: 'review', ...over }) as ArconteDocument;
const msg = (id: string) => ({ id, text: id, isInbound: true, source: 'channel' }) as ChatMessageDto;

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

  it('sends only the filters that are on', () => {
    expect(consoleQuery(NO_FILTERS)).toEqual({});
    expect(
      consoleQuery({ view: 'review', canal: 'Whatsapp', estado: 'error', proveedor: ' Pampa ', search: ' ARC-1 ' }),
    ).toEqual({ view: 'review', canal: 'Whatsapp', estado: 'error', proveedor: 'Pampa', search: 'ARC-1' });
    expect(activeFilterCount({ ...NO_FILTERS, canal: 'Web', proveedor: '  ' })).toBe(1);
  });

  it('puts the card right after the message that carried the document', () => {
    expect(sourceMessageId(doc({ sourceReference: 'conv:m2' }))).toBe('m2');
    expect(sourceMessageId(doc({}))).toBeNull();
    const entries = threadEntries(
      [msg('m1'), msg('m2'), msg('m3')],
      [doc({ id: 'a', sourceReference: 'c:m2' }), doc({ id: 'b', sourceReference: 'c:older' })],
    );
    expect(entries.map((e) => (e.kind === 'card' ? `card:${e.document.id}` : e.message.id))).toEqual([
      'm1',
      'm2',
      'card:a',
      'm3',
      'card:b',
    ]);
  });
});
