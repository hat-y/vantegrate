import { describe, expect, it } from 'vitest';
import {
  SseParser,
  isTerminal,
  isVantiosShortcut,
  searchShortcutLabel,
  toVantiosEvent,
  vantiosShortcutLabel,
} from '../sse';

describe('VantiOS shortcut', () => {
  const base = { altKey: false, shiftKey: false, metaKey: false, ctrlKey: false };

  it('opens on ⌘J and Ctrl+J and leaves ⌘K alone', () => {
    expect(isVantiosShortcut({ ...base, key: 'j', metaKey: true })).toBe(true);
    expect(isVantiosShortcut({ ...base, key: 'J', ctrlKey: true })).toBe(true);
    expect(isVantiosShortcut({ ...base, key: 'k', metaKey: true })).toBe(false);
    expect(isVantiosShortcut({ ...base, key: 'j' })).toBe(false);
  });

  it('formats shortcut labels for Apple vs Windows/Linux platforms', () => {
    expect(vantiosShortcutLabel('MacIntel')).toBe('⌘J');
    expect(vantiosShortcutLabel('Win32')).toBe('Ctrl+J');
    expect(vantiosShortcutLabel('Linux x86_64')).toBe('Ctrl+J');
    expect(searchShortcutLabel('MacIntel')).toBe('⌘K');
    expect(searchShortcutLabel('Win32')).toBe('Ctrl+K');
  });
});

function feedAll(chunks: string[]) {
  const parser = new SseParser();
  return chunks.flatMap((c) => parser.feed(c));
}

describe('SseParser', () => {
  const body = [
    'id: 1',
    'event: TOOL_CALL_START',
    'data: {"call_id":"c1","tool":"arconte.list_docs","label":"Revisando"}',
    '',
    'id: 2',
    'event: TEXT_MESSAGE_DELTA',
    'data: {"message_id":"m1","delta":"Hola"}',
    '',
    '',
  ].join('\n');

  it('returns whole records with their id and event name', () => {
    const records = feedAll([body]);
    expect(records.map((r) => [r.id, r.event])).toEqual([
      ['1', 'TOOL_CALL_START'],
      ['2', 'TEXT_MESSAGE_DELTA'],
    ]);
  });

  it('handles an event split at any byte of the stream, including inside a line', () => {
    for (let cut = 1; cut < body.length; cut++) {
      const records = feedAll([body.slice(0, cut), body.slice(cut)]);
      expect(records.map((r) => r.id)).toEqual(['1', '2']);
      expect(toVantiosEvent(records[1])).toEqual({
        event: 'TEXT_MESSAGE_DELTA',
        data: { message_id: 'm1', delta: 'Hola' },
      });
    }
  });

  it('emits nothing until the blank line that ends the record arrives', () => {
    const parser = new SseParser();
    expect(parser.feed('id: 7\nevent: RUN_FINISHED\ndata: {"a":1}\n')).toEqual([]);
    expect(parser.feed('\n')).toHaveLength(1);
  });

  it('joins multi-line data with newlines and accepts CRLF, even split between chunks', () => {
    const records = feedAll(['id: 3\r\nevent: X\r\ndata: uno\r', '\ndata: dos\r\n\r', '\n']);
    expect(records).toEqual([{ id: '3', event: 'X', data: 'uno\ndos' }]);
  });

  it('skips comments (keep-alives) and keeps the last id for records that omit it', () => {
    const records = feedAll([': keep-alive\n\nid: 4\nevent: A\ndata: {}\n\nevent: B\ndata: {}\n\n']);
    expect(records.map((r) => [r.id, r.event])).toEqual([
      ['4', 'A'],
      ['4', 'B'],
    ]);
  });
});

describe('toVantiosEvent', () => {
  it('types known events and drops unknown names or broken payloads', () => {
    const ok = toVantiosEvent({
      id: '9',
      event: 'RUN_ERROR',
      data: '{"code":"x","message":"m","retryable":true}',
    });
    expect(ok && isTerminal(ok)).toBe(true);
    expect(toVantiosEvent({ id: '1', event: 'SOMETHING_NEW', data: '{}' })).toBeNull();
    expect(toVantiosEvent({ id: '1', event: 'RUN_ERROR', data: '{nope' })).toBeNull();
  });
});
