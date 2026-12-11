import { describe, it, expect } from 'vitest';
import { ARCONTE_NAV } from '../arconte';

describe('ARCONTE_NAV', () => {
  it('matches the expected NavApp shape', () => {
    expect(ARCONTE_NAV).toMatchSnapshot();
  });

  it('has the correct application ID', () => {
    expect(ARCONTE_NAV.ID).toBe('app-arconte');
    expect(ARCONTE_NAV.NAME).toBe('arconte');
    expect(ARCONTE_NAV.LABEL).toBe('Arconte');
    expect(ARCONTE_NAV.ICON).toBe('arconte');
  });

  it('has Procesar and the same Sellium console', () => {
    expect(ARCONTE_NAV.tabs).toHaveLength(2);
    expect(ARCONTE_NAV.tabs[0].SLUG).toBe('process');
    expect(ARCONTE_NAV.tabs[0].COMPONENT_KEY).toBe('ArconteProcessPage');
    expect(ARCONTE_NAV.tabs[1].SLUG).toBe('chat-console');
    expect(ARCONTE_NAV.tabs[1].COMPONENT_KEY).toBe('SelliumChatConsolePage');
    expect(ARCONTE_NAV.tabs[1].REQUIRED_PERMISSION).toBe('tool.chat-console-read:execute');
  });

  it('the tab APP_ID matches the parent NavApp ID', () => {
    expect(ARCONTE_NAV.tabs[0].APP_ID).toBe(ARCONTE_NAV.ID);
  });
});
