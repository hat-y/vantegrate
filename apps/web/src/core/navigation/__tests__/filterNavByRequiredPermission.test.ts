import { describe, expect, it } from 'vitest';
import { createNavApp } from '@/core/navigation/createNavApp';
import {
  filterNavByRequiredPermission,
  tabAllowedByRequiredPermission,
} from '@/core/navigation/filterNavByRequiredPermission';

describe('filterNavByRequiredPermission', () => {
  const apps = [
    createNavApp({
      id: 'sellium',
      label: 'Sellium',
      icon: 'sellium',
      tabs: [
        {
          id: 'chat',
          label: 'Chat',
          slug: 'chat-console',
          componentKey: 'X',
          requiredPermission: 'tool.chat-console-read:execute',
        },
        {
          id: 'customers',
          label: 'Clientes',
          slug: 'customers',
          componentKey: 'Y',
          requiredPermission: 'customers:read',
        },
        {
          id: 'free',
          label: 'Free',
          slug: 'free',
          componentKey: 'Z',
        },
      ],
    }),
  ];

  it('fail-closed when permissions are empty: gated tabs are dropped', () => {
    const filtered = filterNavByRequiredPermission(apps, new Set());
    expect(filtered[0]?.tabs.map((t) => t.SLUG)).toEqual(['free']);
    expect(
      tabAllowedByRequiredPermission({ REQUIRED_PERMISSION: 'tool.chat-console-read:execute' }, new Set()),
    ).toBe(false);
    expect(tabAllowedByRequiredPermission({}, new Set())).toBe(true);
  });

  it('keeps tabs the user can read and unrestricted tabs', () => {
    const filtered = filterNavByRequiredPermission(
      apps,
      new Set(['customers:read']),
    );
    expect(filtered[0]?.tabs.map((t) => t.SLUG)).toEqual([
      'customers',
      'free',
    ]);
  });

  it('drops apps with no remaining tabs', () => {
    const filtered = filterNavByRequiredPermission(
      apps,
      new Set(['unrelated:read']),
    );
    expect(filtered).toHaveLength(1);
    expect(filtered[0]?.tabs.map((t) => t.SLUG)).toEqual(['free']);
  });

  it('tabAllowedByRequiredPermission respects exact key', () => {
    expect(
      tabAllowedByRequiredPermission(
        { REQUIRED_PERMISSION: 'tool.chat-console-read:execute' },
        new Set(['tool.chat-console-read:execute']),
      ),
    ).toBe(true);
    expect(
      tabAllowedByRequiredPermission(
        { REQUIRED_PERMISSION: 'tool.chat-console-read:execute' },
        new Set(['tool.chat-console-send:execute']),
      ),
    ).toBe(false);
  });
});
