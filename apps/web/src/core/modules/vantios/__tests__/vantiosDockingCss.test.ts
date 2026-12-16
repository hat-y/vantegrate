import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

describe('VantiOS docked layout CSS', () => {
  it('pins <main> to calc(100% - panel width) without auto margins so @container never collapses', () => {
    const cssPath = path.resolve(__dirname, '..', 'vantios.css');
    const css = fs.readFileSync(cssPath, 'utf8');
    const ruleMatch = css.match(/html\[data-vantios-docked\]\s+main\s*\{([\s\S]*?)\}/);
    expect(ruleMatch).not.toBeNull();
    const ruleBody = ruleMatch![1].replace(/\/\*[\s\S]*?\*\//g, '');
    expect(ruleBody).toContain('margin-left: 0');
    expect(ruleBody).toContain('margin-right: var(--vantios-panel-w)');
    expect(ruleBody).toContain('width: calc(100% - var(--vantios-panel-w))');
    expect(ruleBody).not.toMatch(/\bwidth\s*:\s*auto\b/);
  });
});
