import { describe, expect, it } from 'vitest';
import {
  canManageChatFolders,
  isAdminRoleKey,
} from '../chatFolderAccess';

describe('isAdminRoleKey', () => {
  it('accepts admin ignoring case and padding', () => {
    expect(isAdminRoleKey('admin')).toBe(true);
    expect(isAdminRoleKey(' Admin ')).toBe(true);
  });

  it('rejects operator, viewer, empty, and missing', () => {
    expect(isAdminRoleKey('operator')).toBe(false);
    expect(isAdminRoleKey('viewer')).toBe(false);
    expect(isAdminRoleKey('')).toBe(false);
    expect(isAdminRoleKey(null)).toBe(false);
    expect(isAdminRoleKey(undefined)).toBe(false);
  });
});

describe('canManageChatFolders', () => {
  it('stays hidden while /me is loading so the + does not flash', () => {
    expect(
      canManageChatFolders({ loading: true, roleKey: 'admin' }),
    ).toBe(false);
  });

  it('shows for admin after /me resolves', () => {
    expect(
      canManageChatFolders({ loading: false, roleKey: 'admin' }),
    ).toBe(true);
  });

  it('hides for operator and viewer after /me resolves', () => {
    expect(
      canManageChatFolders({ loading: false, roleKey: 'operator' }),
    ).toBe(false);
    expect(
      canManageChatFolders({ loading: false, roleKey: 'viewer' }),
    ).toBe(false);
  });
});
