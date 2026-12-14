import { describe, expect, it } from 'vitest';
import { isVantiosShortcut, parseSse } from '../sse';

describe('VantiOS shortcut', () => {
  const base = { altKey: false, shiftKey: false, metaKey: false, ctrlKey: false };

  it('opens on ⌘J and Ctrl+J and leaves ⌘K alone', () => {
    expect(isVantiosShortcut({ ...base, key: 'j', metaKey: true })).toBe(true);
    expect(isVantiosShortcut({ ...base, key: 'J', ctrlKey: true })).toBe(true);
    expect(isVantiosShortcut({ ...base, key: 'k', metaKey: true })).toBe(false);
    expect(isVantiosShortcut({ ...base, key: 'j' })).toBe(false);
  });
});

describe('parseSse', () => {
  it('keeps the phase-1 order and does not invent events that were not sent', () => {
    const body = [
      'id: 1',
      'event: TOOL_CALL_START',
      'data: {"tool":"arconte.list_docs"}',
      '',
      'id: 2',
      'event: TOOL_CALL_RESULT',
      'data: {"status":"ok"}',
      '',
      'id: 3',
      'event: TEXT_MESSAGE_DELTA',
      'data: {"delta":"Hola"}',
      '',
      'id: 4',
      'event: RUN_FINISHED',
      'data: {"ttft_ms":12}',
      '',
    ].join('\n');
    const events = parseSse(body);
    expect(events.map((e) => e.event)).toEqual([
      'TOOL_CALL_START',
      'TOOL_CALL_RESULT',
      'TEXT_MESSAGE_DELTA',
      'RUN_FINISHED',
    ]);
    expect(parseSse('id: 4\nevent: RUN_FINISHED\ndata: {"ttft_ms":12}\n\n')).toHaveLength(1);
  });
});
