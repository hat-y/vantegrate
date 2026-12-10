import { describe, expect, it } from 'vitest';
import {
  appGrantKey,
  appKeysForApps,
  desiredAppGrantsFromAccess,
  effectiveAppAccess,
  isAppAccessGrantKey,
  isAppAvailable,
  isAppHidden,
  userHasAnyAppGrant,
} from '@/core/setup/permissions/appAccess';

describe('appAccess', () => {
  it('normalizes app names into grant keys', () => {
    expect(appGrantKey('Sellium', 'hidden')).toBe('app.sellium:hidden');
    expect(appGrantKey('arconte', 'available')).toBe('app.arconte:available');
    expect(isAppAccessGrantKey('app.sellium:hidden')).toBe(true);
    expect(isAppAccessGrantKey('tab.sellium.customers:available')).toBe(false);
    expect(isAppAccessGrantKey('customers:read')).toBe(false);
  });

  it('fail-open when no app.* grants exist', () => {
    const grants = new Set(['customers:read', 'tab.sellium.customers:available']);
    expect(userHasAnyAppGrant(grants)).toBe(false);
    expect(effectiveAppAccess(grants, 'sellium')).toBe(true);
    expect(effectiveAppAccess(grants, 'arconte')).toBe(true);
  });

  it('hides only apps marked hidden; hidden wins over available', () => {
    const grants = new Set([
      'app.sellium:hidden',
      'app.sellium:available',
      'app.arconte:available',
    ]);
    expect(isAppHidden(grants, 'sellium')).toBe(true);
    expect(isAppAvailable(grants, 'sellium')).toBe(false);
    expect(effectiveAppAccess(grants, 'sellium')).toBe(false);
    expect(effectiveAppAccess(grants, 'arconte')).toBe(true);
  });

  it('builds the desired app grants without touching tab.*', () => {
    const desired = desiredAppGrantsFromAccess([
      { appName: 'sellium', access: false },
      { appName: 'arconte', access: true },
    ]);
    expect(desired).toEqual(['app.arconte:available', 'app.sellium:hidden']);
    expect(desired.some((k) => k.startsWith('tab.'))).toBe(false);
    expect(appKeysForApps(['sellium', 'arconte']).has('app.sellium:hidden')).toBe(true);
  });
});
