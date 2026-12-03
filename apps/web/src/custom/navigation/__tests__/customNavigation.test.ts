import { describe, it, expect } from 'vitest';
import { customNavigation } from '../customNavigation';

describe('customNavigation', () => {
  it('matches the expected NavApp list shape', () => {
    expect(customNavigation()).toMatchSnapshot();
  });

  it('returns exactly 2 NavApps (Sellium + Arconte)', () => {
    const apps = customNavigation();
    expect(apps).toHaveLength(2);
  });

  it('first app is Sellium, second is Arconte', () => {
    const apps = customNavigation();
    expect(apps[0].NAME).toBe('sellium');
    expect(apps[1].NAME).toBe('arconte');
  });

  it('returns the same NavApp references (module-level constants)', () => {
    const a = customNavigation();
    const b = customNavigation();
    // The NavApps are module-level constants, so they're === across calls
    expect(a[0]).toBe(b[0]);
    expect(a[1]).toBe(b[1]);
  });
});
