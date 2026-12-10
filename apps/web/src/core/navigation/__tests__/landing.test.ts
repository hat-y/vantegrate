// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import type { NavApp, NavTab } from '../types';
import { LAST_APP_COOKIE, appEntryHref, rememberLastApp, resolveLanding } from '../landing';

function tab(app: string, slug: string, over: Partial<NavTab> = {}): NavTab {
  return {
    ID: `tab-${app}-${slug}`,
    APP_ID: `app-${app}`,
    LABEL: slug,
    COMPONENT_KEY: 'X',
    SORT_ORDER: 1,
    SLUG: slug,
    DEFAULT_ON: true,
    ...over,
  };
}
function app(slug: string, tabs: NavTab[]): NavApp {
  return { ID: `app-${slug}`, NAME: slug, LABEL: slug, ICON: null, SORT_ORDER: 1, tabs };
}

const sellium = app('sellium', [tab('sellium', 'panel'), tab('sellium', 'chat-console')]);
const arconte = app('arconte', [tab('arconte', 'estadisticas')]);
const empty = app('vacia', []);

describe('appEntryHref', () => {
  it('is the first Default-On tab of the app', () => {
    const a = app('x', [tab('x', 'off', { DEFAULT_ON: false }), tab('x', 'on')]);
    expect(appEntryHref(a)).toBe('/x/on');
  });
  it('falls back to the first tab when none is Default-On', () => {
    const a = app('x', [tab('x', 'a', { DEFAULT_ON: false }), tab('x', 'b', { DEFAULT_ON: false })]);
    expect(appEntryHref(a)).toBe('/x/a');
  });
  it('is null for an app without tabs', () => {
    expect(appEntryHref(empty)).toBeNull();
  });
});

describe('resolveLanding (S6/S7/S10)', () => {
  const apps = [sellium, arconte];

  it('(a) the last app used wins over the group default', () => {
    expect(resolveLanding({ apps, lastApp: 'arconte', defaultAppSlug: 'sellium' })).toBe('/arconte/estadisticas');
  });
  it('(a) matches the slug ignoring case', () => {
    expect(resolveLanding({ apps, lastApp: 'ARCONTE' })).toBe('/arconte/estadisticas');
  });
  it('(b) a last app the user can no longer see falls to the group default', () => {
    expect(resolveLanding({ apps, lastApp: 'borrada', defaultAppSlug: 'arconte' })).toBe('/arconte/estadisticas');
  });
  it('(b) without a last app, the group default', () => {
    expect(resolveLanding({ apps, lastApp: null, defaultAppSlug: 'arconte' })).toBe('/arconte/estadisticas');
  });
  it('(c) a default the user cannot see falls to the first app of the navigation', () => {
    expect(resolveLanding({ apps, lastApp: null, defaultAppSlug: 'oculta' })).toBe('/sellium/panel');
  });
  it('(c) nothing remembered: the first app with a tab (apps without tabs are skipped)', () => {
    expect(resolveLanding({ apps: [empty, arconte, sellium] })).toBe('/arconte/estadisticas');
  });
  it('(d) no apps: null (the "sin aplicaciones" page)', () => {
    expect(resolveLanding({ apps: [], lastApp: 'sellium', defaultAppSlug: 'sellium' })).toBeNull();
    expect(resolveLanding({ apps: [empty] })).toBeNull();
  });
});

describe('rememberLastApp', () => {
  afterEach(() => {
    document.cookie = `${LAST_APP_COOKIE}=; path=/; max-age=0`;
  });
  it('writes a cookie the server can read (lowercased slug, path /)', () => {
    rememberLastApp('Arconte');
    expect(document.cookie).toContain(`${LAST_APP_COOKIE}=arconte`);
  });
  it('ignores an empty slug', () => {
    rememberLastApp('');
    expect(document.cookie).not.toContain(LAST_APP_COOKIE);
  });
});
