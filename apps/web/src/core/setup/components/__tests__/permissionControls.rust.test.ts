// S19a: the administrator must be able to give every permission the product defines. The grants are
// read from the Rust sources as text: a new `TOOL_*` without a control in «Permisos» fails here.
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { VantiosActionDto } from '@vantegrate/api-types';
import { appKeys, buildApps } from '../permission-set-detail/catalogue';

const CRATES = path.resolve(__dirname, '../../../../../../../backend/crates');

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return sources(full);
    // The unit tests at the end of a file invent keys of their own.
    return entry.name.endsWith('.rs') ? [readFileSync(full, 'utf8').split('#[cfg(test)]\nmod ')[0]!] : [];
  });
}

const RUST = ['vantegrate-core-types', 'vantegrate-core-api'].flatMap((crate) => sources(path.join(CRATES, crate, 'src')));
const all = (pattern: RegExp) => RUST.flatMap((text) => [...text.matchAll(pattern)]);

const constants = new Map(all(/const (TOOL_[A-Z0-9_]+): &str =\s*"([^"]+)"/g).map((m) => [m[1]!, m[2]!]));
const literals = all(/ResourceType::Tool,\s*"([a-z0-9_-]+)"/g).map((m) => m[1]!);
const defined = [...new Set([...constants.values(), ...literals])].sort();
// The VantiOS write actions reach the screen through the server's catalogue of actions.
const actions = all(/^\s+grant: (TOOL_[A-Z0-9_]+),/gm).map((m) => {
  const grantKey = `tool.${constants.get(m[1]!)}:execute`;
  return { key: grantKey, app: 'records', label: grantKey, description: '', grantKey, reversible: true } as unknown as VantiosActionDto;
});

const tab = (appName: string, tabSlug: string) => ({
  appName,
  appLabel: appName,
  tabSlug,
  tabLabel: tabSlug,
  tabId: `${appName}-${tabSlug}`,
  permApp: appName,
  permTab: tabSlug,
});

describe('every permission of the product has a control', () => {
  const controlled = new Set(
    buildApps({
      catalog: { objects: [], fields: [] },
      tabs: [tab('arconte', 'consola'), tab('sellium', 'chat-console')],
      vantios: actions,
    }).flatMap(appKeys),
  );

  it('reads the constants of the server', () => {
    expect(defined).toEqual(expect.arrayContaining(['vantios', 'vantios-usage', 'arconte_approve', 'login-as']));
    expect(actions.length).toBeGreaterThan(10);
  });

  it.each(defined)('tool.%s:execute', (tool) => {
    expect(controlled.has(`tool.${tool}:execute`)).toBe(true);
  });
});
