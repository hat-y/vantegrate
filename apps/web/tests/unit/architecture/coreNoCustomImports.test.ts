import { mkdtempSync, rmSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';

const root = resolve(__dirname, '../../..');
const probeDir = join(root, 'src/core/__arch_probe__');

async function lint(files: Record<string, string>) {
  mkdirSync(probeDir, { recursive: true });
  const scratch = mkdtempSync(join(tmpdir(), 'arch-'));
  try {
    for (const [name, code] of Object.entries(files)) writeFileSync(join(probeDir, name), code);
    const eslint = new ESLint({ cwd: root });
    const results = await eslint.lintFiles(Object.keys(files).map((n) => join(probeDir, n)));
    return results.flatMap((r) => r.messages.filter((m) => m.ruleId === 'no-restricted-syntax'));
  } finally {
    rmSync(probeDir, { recursive: true, force: true });
    rmSync(scratch, { recursive: true, force: true });
  }
}

describe('architecture: no file may import custom (T14)', () => {
  it('fails a new file importing @/custom, relatively, re-exporting, dynamically or mocking', async () => {
    const msgs = await lint({
      'a.ts': "import x from '@/custom/lib/x';\nexport const a = x;\n",
      'b.ts': "import y from '../../custom/lib/y';\nexport const b = y;\n",
      'c.ts': "export * from '@/custom/lib/z';\n",
      'd.ts': "export const d = () => import('@/custom/lib/w');\n",
      'e.ts': "import { vi } from 'vitest';\nvi.mock('@/custom/lib/v', () => ({}));\n",
    });
    expect(msgs.map((m) => m.message)).toEqual(expect.arrayContaining([expect.stringContaining('src/custom was removed')]));
    expect(msgs.length).toBe(5);
  });

  it('allows core files that import core and external modules', async () => {
    const msgs = await lint({
      'ok.ts': "import { join } from 'node:path';\nimport z from '@/core/lib/z';\nexport const ok = [join, z];\n",
    });
    expect(msgs).toEqual([]);
  });

  it('probe directory is cleaned up', () => {
    expect(existsSync(probeDir)).toBe(false);
  });
});
