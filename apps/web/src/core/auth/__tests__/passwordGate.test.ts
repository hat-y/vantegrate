import { describe, expect, it } from 'vitest';
import { CHANGE_PASSWORD_PATH, passwordChangeRedirect } from '../passwordGate';

describe('passwordChangeRedirect', () => {
  it('redirects every page except the change page and logout while the password is temporary', () => {
    for (const path of ['/dashboard', '/setup', '/sellium/orders?x=1', '/account', '/account/password/x', '/']) {
      expect(passwordChangeRedirect(true, path), path).toBe(CHANGE_PASSWORD_PATH);
    }
    for (const path of ['/account/password', '/account/password?next=1', '/account/password/', '/api/auth/logout']) {
      expect(passwordChangeRedirect(true, path), path).toBeNull();
    }
  });

  it('never redirects without the flag or without a known path', () => {
    expect(passwordChangeRedirect(false, '/dashboard')).toBeNull();
    expect(passwordChangeRedirect(undefined, '/dashboard')).toBeNull();
    expect(passwordChangeRedirect(true, null)).toBeNull();
  });
});
