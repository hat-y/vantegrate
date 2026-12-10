import { describe, expect, it } from 'vitest';
import {
  appGrantKey,
  appKeysForApps,
  desiredAppGrantsFromAccess,
  effectiveAppAccess,
  isAppAccessGrantKey,
  isAppHidden,
  isAppVisible,
  userHasAnyAppGrant,
} from '@/core/setup/permissions/appAccess';

/**
 * Mirrors `app_visible` in backend/crates/vantegrate-core-api/src/navigation.rs: an app is
 * accessible with `app.<slug>:visible` and without `app.<slug>:hidden` (hidden wins). Rust's
 * app actions are `visible` | `hidden` (grants.rs ResourceType::App).
 */
describe('appAccess (Rust grant strings, default-deny)', () => {
  it('normalizes app names into Rust grant keys', () => {
    expect(appGrantKey('Sellium', 'hidden')).toBe('app.sellium:hidden');
    expect(appGrantKey('arconte', 'visible')).toBe('app.arconte:visible');
    expect(isAppAccessGrantKey('app.sellium:hidden')).toBe(true);
    expect(isAppAccessGrantKey('app.sellium:visible')).toBe(true);
    expect(isAppAccessGrantKey('app.sellium:available')).toBe(false);
    expect(isAppAccessGrantKey('tab.sellium.customers:available')).toBe(false);
    expect(isAppAccessGrantKey('customers:read')).toBe(false);
  });

  it('deny/allow matrix matches Rust app_visible', () => {
    const cases: Array<[string[], boolean]> = [
      [[], false],
      [['customers:read', 'tab.sellium.customers:available'], false],
      [['app.sellium:visible'], true],
      [['app.sellium:hidden'], false],
      [['app.sellium:visible', 'app.sellium:hidden'], false],
      [['app.sellium:available'], false],
      [['app.arconte:visible'], false],
    ];
    for (const [grants, expected] of cases) {
      expect(effectiveAppAccess(grants, 'sellium'), grants.join(',')).toBe(expected);
      expect(effectiveAppAccess(new Set(grants), 'sellium'), grants.join(',')).toBe(expected);
    }
  });

  it('keeps apps independent', () => {
    const grants = new Set(['app.sellium:hidden', 'app.arconte:visible']);
    expect(isAppHidden(grants, 'sellium')).toBe(true);
    expect(isAppVisible(grants, 'sellium')).toBe(false);
    expect(effectiveAppAccess(grants, 'arconte')).toBe(true);
    expect(userHasAnyAppGrant(grants)).toBe(true);
    expect(userHasAnyAppGrant(new Set(['customers:read']))).toBe(false);
  });

  it('builds the desired app grants without touching tab.*', () => {
    const desired = desiredAppGrantsFromAccess([
      { appName: 'sellium', access: false },
      { appName: 'arconte', access: true },
    ]);
    expect(desired).toEqual(['app.arconte:visible', 'app.sellium:hidden']);
    expect(desired.some((k) => k.startsWith('tab.'))).toBe(false);
    const keys = appKeysForApps(['sellium', 'arconte']);
    expect(keys.has('app.sellium:hidden')).toBe(true);
    expect(keys.has('app.sellium:visible')).toBe(true);
    expect(keys.has('app.sellium:available')).toBe(false);
  });
});
