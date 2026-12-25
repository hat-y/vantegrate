// The edge sends some paths of the tenant host straight to the API (ops/platform/Caddyfile), so a
// route of the web under one of them never runs in production, although it does in development.
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const API = path.resolve(__dirname, '..');
const CADDYFILE = path.resolve(__dirname, '../../../../../../ops/platform/Caddyfile');

function routes(dir: string, url = '/api'): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.isFile()) return entry.name === 'route.ts' ? [url] : [];
    if (entry.name.startsWith('__')) return [];
    return routes(path.join(dir, entry.name), `${url}/${entry.name}`);
  });
}

function toTheApi(): RegExp[] {
  const line = /^\s*@rust path (.+)$/m.exec(readFileSync(CADDYFILE, 'utf8'));
  if (!line) throw new Error('the Caddyfile no longer has the matcher @rust');
  const escape = (text: string) => text.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
  return line[1].trim().split(/\s+/).map((p) => new RegExp(`^${p.split('*').map(escape).join('.*')}$`));
}

describe('routes of the web behind the edge', () => {
  it('none is under a path that the edge sends to the API', () => {
    const owned = toTheApi();
    const found = routes(API);
    expect(owned.length).toBeGreaterThan(10);
    expect(found.length).toBeGreaterThan(10);
    expect(found.filter((route) => owned.some((p) => p.test(route)))).toEqual([]);
  });
});
