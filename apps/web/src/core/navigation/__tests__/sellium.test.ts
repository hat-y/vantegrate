import { describe, it, expect } from 'vitest';
import { SELLIUM_NAV } from '../sellium';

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

  it('has exactly 5 tabs in the correct order', () => {
    expect(SELLIUM_NAV.tabs).toHaveLength(5);
    expect(SELLIUM_NAV.tabs[0].SLUG).toBe('chat-console');
    expect(SELLIUM_NAV.tabs[1].SLUG).toBe('customers');
    expect(SELLIUM_NAV.tabs[2].SLUG).toBe('products');
    expect(SELLIUM_NAV.tabs[3].SLUG).toBe('categories');
    expect(SELLIUM_NAV.tabs[4].SLUG).toBe('orders');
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
});
