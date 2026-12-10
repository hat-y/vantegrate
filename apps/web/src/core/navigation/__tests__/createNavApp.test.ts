import { describe, it, expect } from 'vitest';
import { createNavApp } from '../createNavApp';
import type { NavApp } from '../types';

describe('createNavApp', () => {
  // ---------------------------------------------------------------------------
  // Happy path
  // ---------------------------------------------------------------------------

  it('creates a valid NavApp from input', () => {
    const app = createNavApp({
      id: 'sellium',
      label: 'Sellium',
      icon: 'chat_bubble',
      tabs: [
        { id: 'chat-console', label: 'Chat Console', slug: 'chat-console', componentKey: 'SelliumChatConsolePage' },
        { id: 'customers', label: 'Clientes', slug: 'customers', componentKey: 'CustomerPage' },
      ],
    });

    expect(app.ID).toBe('app-sellium');
    expect(app.NAME).toBe('sellium');
    expect(app.LABEL).toBe('Sellium');
    expect(app.ICON).toBe('chat_bubble');
    expect(app.SORT_ORDER).toBe(0);
    expect(app.tabs).toHaveLength(2);

    // First tab
    expect(app.tabs[0].ID).toBe('tab-sellium-chat-console');
    expect(app.tabs[0].APP_ID).toBe('app-sellium');
    expect(app.tabs[0].LABEL).toBe('Chat Console');
    expect(app.tabs[0].COMPONENT_KEY).toBe('SelliumChatConsolePage');
    expect(app.tabs[0].SORT_ORDER).toBe(1);
    expect(app.tabs[0].SLUG).toBe('chat-console');

    // Second tab
    expect(app.tabs[1].ID).toBe('tab-sellium-customers');
    expect(app.tabs[1].APP_ID).toBe('app-sellium');
    expect(app.tabs[1].LABEL).toBe('Clientes');
    expect(app.tabs[1].COMPONENT_KEY).toBe('CustomerPage');
    expect(app.tabs[1].SORT_ORDER).toBe(2);
    expect(app.tabs[1].SLUG).toBe('customers');
  });

  it('passes requiredPermission through as REQUIRED_PERMISSION', () => {
    const app = createNavApp({
      id: 'sellium',
      label: 'Sellium',
      icon: 'chat_bubble',
      tabs: [
        {
          id: 'chat',
          label: 'Chat',
          slug: 'chat-console',
          componentKey: 'ChatPage',
          requiredPermission: 'tool.chat-console-read:execute',
        },
      ],
    });
    expect(app.tabs[0]?.REQUIRED_PERMISSION).toBe('tool.chat-console-read:execute');
  });

  it('handles empty tabs array', () => {
    const app = createNavApp({
      id: 'empty',
      label: 'Empty',
      icon: 'apps',
      tabs: [],
    });

    expect(app.ID).toBe('app-empty');
    expect(app.NAME).toBe('empty');
    expect(app.tabs).toHaveLength(0);
  });

  it('label and icon are passed through verbatim', () => {
    const app = createNavApp({
      id: 'test',
      label: 'Mi Aplicación 😎',
      icon: 'custom-icon-key',
      tabs: [],
    });

    expect(app.LABEL).toBe('Mi Aplicación 😎');
    expect(app.ICON).toBe('custom-icon-key');
  });

  it('sorts tabs by input array position', () => {
    const app = createNavApp({
      id: 'sort',
      label: 'Sort',
      icon: 'sort',
      tabs: [
        { id: 'c', label: 'C', slug: 'c', componentKey: 'CPage' },
        { id: 'a', label: 'A', slug: 'a', componentKey: 'APage' },
        { id: 'b', label: 'B', slug: 'b', componentKey: 'BPage' },
      ],
    });

    expect(app.tabs).toHaveLength(3);
    expect(app.tabs[0].SORT_ORDER).toBe(1);
    expect(app.tabs[1].SORT_ORDER).toBe(2);
    expect(app.tabs[2].SORT_ORDER).toBe(3);
    // Order preserved from input
    expect(app.tabs[0].LABEL).toBe('C');
    expect(app.tabs[1].LABEL).toBe('A');
    expect(app.tabs[2].LABEL).toBe('B');
  });

  // ---------------------------------------------------------------------------
  // Validation
  // ---------------------------------------------------------------------------

  it('throws when id is empty', () => {
    expect(() =>
      createNavApp({ id: '', label: 'Bad', icon: 'bad', tabs: [] }),
    ).toThrow('id must be non-empty');
  });

  it('throws when id is only whitespace', () => {
    expect(() =>
      createNavApp({ id: '   ', label: 'Bad', icon: 'bad', tabs: [] }),
    ).toThrow('id must be non-empty');
  });

  it('throws on duplicate slugs within the same app', () => {
    expect(() =>
      createNavApp({
        id: 'dup',
        label: 'Dup',
        icon: 'dup',
        tabs: [
          { id: 'one', label: 'One', slug: 'same-slug', componentKey: 'OnePage' },
          { id: 'two', label: 'Two', slug: 'same-slug', componentKey: 'TwoPage' },
        ],
      }),
    ).toThrow('Duplicate slug');
  });

  it('case-insensitive duplicate slug detection', () => {
    expect(() =>
      createNavApp({
        id: 'dup',
        label: 'Dup',
        icon: 'dup',
        tabs: [
          { id: 'one', label: 'One', slug: 'MySlug', componentKey: 'OnePage' },
          { id: 'two', label: 'Two', slug: 'myslug', componentKey: 'TwoPage' },
        ],
      }),
    ).toThrow('Duplicate slug');
  });

  it('throws when a tab id is empty', () => {
    expect(() =>
      createNavApp({
        id: 'app',
        label: 'App',
        icon: 'app',
        tabs: [{ id: '', label: 'Bad', slug: 'bad', componentKey: 'BadPage' }],
      }),
    ).toThrow('tab id must be non-empty');
  });

  it('throws when a tab slug is empty', () => {
    expect(() =>
      createNavApp({
        id: 'app',
        label: 'App',
        icon: 'app',
        tabs: [{ id: 'tab', label: 'Bad', slug: '', componentKey: 'BadPage' }],
      }),
    ).toThrow('tab slug must be non-empty');
  });

  // ---------------------------------------------------------------------------
  // Immutability / type-safety
  // ---------------------------------------------------------------------------

  it('returns a NavApp typed object', () => {
    const app: NavApp = createNavApp({
      id: 'typed',
      label: 'Typed',
      icon: 'typed',
      tabs: [{ id: 't', label: 'T', slug: 't', componentKey: 'TPage' }],
    });

    // The type assertion above (no compile error) and these runtime checks
    // together prove the shape is compatible.
    expect(typeof app.ID).toBe('string');
    expect(Array.isArray(app.tabs)).toBe(true);
    expect(typeof app.SORT_ORDER).toBe('number');
  });
});
