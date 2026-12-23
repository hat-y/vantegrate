import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = path.resolve(__dirname, '../../../..');
/** The only files that may pull the charts library in; both load when a chart is drawn. */
const ALLOWED = ['core/modules/vantios/EChartCanvas.tsx', 'core/modules/vantios/echartsTheme.ts'];

describe('the charts library', () => {
  it('is reached only from the canvas that loads apart: one static import puts 200 KB in every page', () => {
    const files = readdirSync(SRC, { recursive: true, encoding: 'utf8' }).filter(
      (file) => /\.tsx?$/.test(file) && !file.includes('__tests__'),
    );
    const pulling = files.filter((file) =>
      /^import (?!type )[^;]*from '(echarts[^']*|[^']*\/(echartsTheme|EChartCanvas))'/m.test(readFileSync(path.join(SRC, file), 'utf8')),
    );
    expect(pulling.sort()).toEqual([...ALLOWED].sort());
  });
});
