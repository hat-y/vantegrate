import { describe, expect, it } from 'vitest';
import { FOLDER_NONE_VALUE } from '../conversationFilterCatalog';
import { folderToAsk } from '../conversationFilterMatch';

const row = (operator: '__eq' | '__in' | '__null', value: string) => ({ id: 'r', field: 'folderId', operator, value });

describe('folderToAsk (S11)', () => {
  it('asks the chosen folder when the panel says nothing else about folders', () => {
    expect(folderToAsk('f1', [])).toBe('f1');
    expect(folderToAsk('f1', [row('__eq', 'f1')])).toBe('f1');
    expect(folderToAsk('none', [row('__eq', FOLDER_NONE_VALUE)])).toBe('none');
    // An unfinished row filters nothing.
    expect(folderToAsk('f1', [row('__eq', '')])).toBe('f1');
  });

  it('asks for the folders of the panel, which the server answers (S13)', () => {
    expect(folderToAsk('f1', [row('__in', 'f1,f2')])).toBe('f1,f2');
    expect(folderToAsk('f1', [row('__eq', 'f2')])).toBe('f2');
    expect(folderToAsk('all', [row('__null', '')])).toBe('none');
  });

  it('asks for every folder when the rows contradict each other: they filter the loaded ones', () => {
    expect(folderToAsk('f1', [row('__eq', 'f1'), row('__eq', 'f2')])).toBe('all');
  });
});
