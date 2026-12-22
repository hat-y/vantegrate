// Every Setup page is built from the same pieces (core/setup/components/ui). This reads the sources
// so a page cannot grow its own header, switch or accent again.
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const CORE = join(__dirname, '..', '..');
const UI = 'setup/components/ui/';

function sources(dir: string): string[] {
  return readdirSync(join(CORE, dir), { withFileTypes: true }).flatMap((entry) => {
    const path = `${dir}/${entry.name}`;
    if (entry.isDirectory()) return entry.name === '__tests__' ? [] : sources(path);
    return entry.name.endsWith('.tsx') ? [path] : [];
  });
}

const FILES = [
  ...sources('setup/components'),
  ...sources('modules/vantios/setup'),
  'modules/arconte/components/ArconteSetupPage.tsx',
  'modules/assistant/components/AssistantRuntimeSettings.tsx',
].map((path) => ({ path: relative('.', path), code: readFileSync(join(CORE, path), 'utf8') }));

const offenders = (pattern: RegExp, allowed: string[] = []): string[] =>
  FILES.filter(({ path, code }) => !path.startsWith(UI) && !allowed.includes(path) && pattern.test(code)).map(
    ({ path }) => path,
  );

// The title of a conversation is what the person asked: one truncated line, next to its own actions.
const OWN_HEADING = ['modules/vantios/setup/ConversationDetail.tsx'];

describe('Setup pages share one UI', () => {
  it('reads every page', () => {
    expect(FILES.length).toBeGreaterThan(40);
  });

  it('take the title from SetupPageHeader', () => {
    expect(offenders(/<h1\b/, OWN_HEADING)).toEqual([]);
  });

  it('use one switch', () => {
    expect(offenders(/role="switch"/)).toEqual([]);
  });

  it('show every table with DataTable, the default table of the platform', () => {
    // The chart carries its figures as a table for screen readers only: it is never seen.
    expect(offenders(/<table\b/, ['modules/vantios/setup/UsageChart.tsx'])).toEqual([]);
  });

  it('use one save bar', () => {
    expect(offenders(/aria-label="Cambios sin guardar"/)).toEqual([]);
  });

  it('keep the platform accent and the shared section title size', () => {
    expect(offenders(/data-accent=/)).toEqual([]);
    expect(offenders(/<h2[^>]*font-display text-(?:base|lg|2xl)/)).toEqual([]);
  });

  it('name in the breadcrumbs only groups that the sidebar shows', () => {
    expect(offenders(/label: ['"]Administración['"]|breadcrumbGroupLabel/)).toEqual([]);
  });

  it('remaps the text colour for plain CSS too, not only for the Tailwind classes', () => {
    const css = readFileSync(join(CORE, 'design-system/sellium.css'), 'utf8');
    const scope = css.slice(css.lastIndexOf("[data-tone='neutral'],"));
    expect(scope.slice(0, scope.indexOf('}'))).toContain('--color-text-main: var(--text-main);');
  });
});
