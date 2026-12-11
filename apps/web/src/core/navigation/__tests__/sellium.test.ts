import { describe, it, expect } from 'vitest';
import { SELLIUM_NAV } from '../sellium';
import { filterNavByRequiredPermission } from '../filterNavByRequiredPermission';
import { CHAT_TOOL } from '@/core/modules/chat/lib/chatToolGate';

describe('SELLIUM_NAV', () => {
  it('matches the expected NavApp shape', () => {
    expect(SELLIUM_NAV).toMatchSnapshot();
  });

  it('has the correct application ID', () => {
    expect(SELLIUM_NAV.ID).toBe('app-sellium');
    expect(SELLIUM_NAV.NAME).toBe('sellium');
    expect(SELLIUM_NAV.LABEL).toBe('Sellium');
    expect(SELLIUM_NAV.ICON).toBe('chat_bubble');
  });

  it('has exactly 6 tabs in the correct order, Panel first', () => {
    expect(SELLIUM_NAV.tabs.map((t) => t.SLUG)).toEqual([
      'panel',
      'chat-console',
      'customers',
      'products',
      'categories',
      'orders',
    ]);
    expect(SELLIUM_NAV.tabs[0].LABEL).toBe('Panel');
    expect(SELLIUM_NAV.tabs[0].COMPONENT_KEY).toBe('SelliumPanelPage');
  });

  it('exposes Categorías as a launcher tab on EntityScreen', () => {
    const categories = SELLIUM_NAV.tabs.find((t) => t.SLUG === 'categories');
    expect(categories?.LABEL).toBe('Categorías');
    expect(categories?.COMPONENT_KEY).toBe('CategoryPage');
    expect(categories?.REQUIRED_PERMISSION).toBe('categories:read');
  });

  it('every tab has a valid COMPONENT_KEY', () => {
    for (const tab of SELLIUM_NAV.tabs) {
      expect(typeof tab.COMPONENT_KEY).toBe('string');
      expect(tab.COMPONENT_KEY.length).toBeGreaterThan(0);
    }
  });

  it('all tab APP_ID values match the parent NavApp ID', () => {
    for (const tab of SELLIUM_NAV.tabs) {
      expect(tab.APP_ID).toBe(SELLIUM_NAV.ID);
    }
  });

  it('slugs are unique within the app', () => {
    const slugs = SELLIUM_NAV.tabs.map((t) => t.SLUG.toLowerCase());
    expect(new Set(slugs).size).toBe(slugs.length);
  });

  describe('chat console tab gate', () => {
    const slugs = (perms: string[]): string[] =>
      filterNavByRequiredPermission([SELLIUM_NAV], new Set(perms))[0]?.tabs.map(
        (t) => t.SLUG,
      ) ?? [];

    it('is gated by the backend read tool', () => {
      const tab = SELLIUM_NAV.tabs.find((t) => t.SLUG === 'chat-console');
      expect(tab?.REQUIRED_PERMISSION).toBe('tool.chat-console-read:execute');
    });

    it('shows the tab to a user with the read tool', () => {
      expect(slugs([CHAT_TOOL.read])).toContain('chat-console');
    });

    it('hides the tab from a user with only the legacy chat:read key', () => {
      expect(slugs(['chat:read'])).not.toContain('chat-console');
    });

    it('hides the tab from a user with no grants', () => {
      expect(slugs([])).not.toContain('chat-console');
    });
  });
});
