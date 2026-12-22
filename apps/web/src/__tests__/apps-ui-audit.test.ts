import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = join(process.cwd(), 'src');

/** Not record lists: the table itself, an editable form, chart data, chat text and the old custom objects panel. */
const OWN_TABLE = [
  'core/components/ui/DataTable.tsx',
  'core/components/ui/ResponsiveTable.tsx',
  'core/components/admin/AdminCustomObjectsPanel.tsx',
  'core/modules/arconte/components/LinesTab.tsx',
  'core/modules/chat/components/MarkdownText.tsx',
  'core/modules/vantios/VisualReportModal.tsx',
  'core/modules/vantios/setup/UsageChart.tsx',
];

const WITH_PAGE_HEADER = [
  'core/pages/sellium/panel/page.tsx',
  'core/modules/arconte/components/InboxPage.tsx',
  'core/modules/arconte/components/InsightsPage.tsx',
  'core/components/entity/EntityList.tsx',
  'app/(app)/account/page.tsx',
];

function components(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === '__tests__' ? [] : components(path);
    return entry.name.endsWith('.tsx') && !entry.name.includes('.test.') ? [path] : [];
  });
}

describe('one UI for every app', () => {
  it('lists use DataTable, never a table of their own', () => {
    const own = components(SRC)
      .filter((path) => /<table[\s>]/.test(readFileSync(path, 'utf8')))
      .map((path) => relative(SRC, path));
    expect(own.sort()).toEqual([...OWN_TABLE].sort());
  });

  it.each(WITH_PAGE_HEADER)('%s has the common header', (name) => {
    const source = readFileSync(join(SRC, name), 'utf8');
    expect(source).toMatch(/<PageHeader\b/);
    expect(source).not.toMatch(/<h1\b/);
  });
});
