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
    expect(offenders(/<table\b/)).toEqual([]);
  });

  it('use one save bar', () => {
    expect(offenders(/aria-label="Cambios sin guardar"/)).toEqual([]);
  });

  it('keep the platform accent and the shared section title size', () => {
    expect(offenders(/data-accent=/)).toEqual([]);
    expect(offenders(/<h2[^>]*font-display text-(?:lg|xl|2xl)/)).toEqual([]);
    expect(offenders(/<h2[^>]*text-text-main/)).toEqual([]);
  });

  it('give every select the platform arrow', () => {
    const bare = FILES.filter(({ code }) =>
      code
        .split('<select')
        .slice(1)
        .some((rest) => !/setupInput|inputClass|setup-select/.test(rest.split(/<option|<\/select>|\.map\(/)[0])),
    ).map(({ path }) => path);
    expect(bare).toEqual([]);
  });

  it('leave the navy panel to its own piece', () => {
    expect(offenders(/data-setup-panel/)).toEqual([]);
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

// Every colour of the shared pieces is a semantic token (AGENTS.md rule 5).
const LITERAL_COLOR =
  /#[0-9a-f]{3,8}\b|%23[0-9a-f]{3}|\b(?:rgba?|hsla?|oklch|oklab)\(|\b(?:bg|text|border|ring|fill|stroke|outline|from|via|to|accent|divide|shadow|decoration|caret)(?:-[trblxy])?-(?:(?:white|black)\b|(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d)|-\[(?:#|rgb|hsl|oklch|color:)/i;

// Written before this rule, and used by apps that keep their look.
const LEGACY_COLORS = ['ConfirmDialog.tsx', 'Modal.tsx', 'StatusPath.tsx', 'Toast.tsx'];

const colorOffenders = (dir: string, allowed: string[] = []): string[] =>
  readdirSync(join(CORE, dir)).filter(
    (name) => /\.tsx?$/.test(name) && !allowed.includes(name) && LITERAL_COLOR.test(readFileSync(join(CORE, dir, name), 'utf8')),
  );

describe('Shared pieces take every colour from the tokens', () => {
  it.each(['bg-blue-900', 'text-white/70', 'border-amber-500', 'bg-[#0B1058]', '#FCA811', 'rgb(0 0 0)', "stroke='%23fff'"])(
    'recognises %s',
    (value) => expect(LITERAL_COLOR.test(value)).toBe(true),
  );

  it('accepts the semantic tokens', () => {
    expect(LITERAL_COLOR.test('bg-panel text-panel-muted border-panel-line bg-surface-alt text-status-danger')).toBe(false);
  });

  it('has no literal colour in the Setup pieces nor in the platform pieces', () => {
    expect(colorOffenders('setup/components/ui')).toEqual([]);
    expect(colorOffenders('components/ui', LEGACY_COLORS)).toEqual([]);
  });

  it('has no literal colour in the menu, the home or their icons', () => {
    expect(colorOffenders('setup/components/home')).toEqual([]);
    const menu = ['SetupShell', 'SetupSidebar', 'SetupHome', 'SetupSearchInput', 'SetupSearchResults', 'SetupBreadcrumbs'];
    expect(
      menu.filter((name) => LITERAL_COLOR.test(readFileSync(join(CORE, `setup/components/${name}.tsx`), 'utf8'))),
    ).toEqual([]);
  });

  it('draws the arrow of a select with a token', () => {
    const css = readFileSync(join(CORE, '../app/globals.css'), 'utf8');
    const rule = css.slice(css.indexOf('select.setup-select {'));
    const body = rule.slice(0, rule.indexOf('}'));
    expect(body).toContain('var(--color-text-muted)');
    expect(body).not.toMatch(LITERAL_COLOR);
  });
});

describe('Shared Setup pieces keep the 4 px spacing scale', () => {
  it('has no half step of 6, 10 or 14 px in a margin, padding or gap', () => {
    const halfStep = /(?<![\w-])(?:[mp][trblxy]?|gap(?:-[xy])?|space-[xy])-(?:1\.5|2\.5|3\.5)(?![\w.])/;
    const files = [
      ...readdirSync(join(CORE, UI)).map((name) => `${UI}${name}`),
      'setup/components/SetupBreadcrumbs.tsx',
      ...readdirSync(join(CORE, 'setup/components/home')).map((name) => `setup/components/home/${name}`),
    ];
    expect(files.filter((path) => halfStep.test(readFileSync(join(CORE, path), 'utf8')))).toEqual([]);
  });
});
