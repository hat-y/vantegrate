// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';

afterEach(() => {
  vi.restoreAllMocks();
});

// Mock useTabs
const mockReopenLastClosed = vi.fn();
const mockTabs = {
  state: {
    tabs: [],
    activeTabId: null,
    capModalPending: null,
    tombstones: [],
    lastSeenByActor: {},
    localLamport: 1,
  },
  dispatch: vi.fn(),
  openTabOrFocus: vi.fn(),
  closeTab: vi.fn(),
  pinTab: vi.fn(),
  unpinTab: vi.fn(),
  activateTab: vi.fn(),
  reopenLastClosed: mockReopenLastClosed,
  clear: vi.fn(),
  hydrate: vi.fn(),
};

vi.mock('@/core/tabs/useTabs', () => ({
  useTabs: () => mockTabs,
}));

// Mock reopenRing
const mockRingSize = vi.fn(() => 0);
vi.mock('@/core/tabs/reopenRing', () => ({
  ringSize: () => mockRingSize(),
  pushToRing: vi.fn(),
  popFromRing: vi.fn(),
  clearRing: vi.fn(),
}));

describe('ReopenShortcut', () => {
  beforeEach(() => {
    mockReopenLastClosed.mockReset();
    mockRingSize.mockReturnValue(0);
  });

  it('RED: keydown with (meta|ctrl)+shift+T + ring non-empty → reopenLastClosed called + preventDefault called', async () => {
    mockRingSize.mockReturnValue(2); // non-empty ring

    // Import the component — this installs the keydown listener
    const { ReopenShortcut } = await import(
      '@/custom/components/tabs/ReopenShortcut'
    );
    // We need to render the component to activate the useEffect
    const React = await import('react');
    const { render } = await import('@testing-library/react');
    render(React.createElement(ReopenShortcut));

    const event = new KeyboardEvent('keydown', {
      key: 'T',
      shiftKey: true,
      metaKey: true,
      ctrlKey: false,
      altKey: false,
      repeat: false,
      bubbles: true,
    });
    const preventDefaultSpy = vi.spyOn(event, 'preventDefault');

    document.dispatchEvent(event);

    expect(mockReopenLastClosed).toHaveBeenCalled();
    expect(preventDefaultSpy).toHaveBeenCalled();
  });

  it('RED: ring empty → no preventDefault', async () => {
    mockRingSize.mockReturnValue(0); // empty ring

    const { ReopenShortcut } = await import(
      '@/custom/components/tabs/ReopenShortcut'
    );
    const React = await import('react');
    const { render } = await import('@testing-library/react');
    render(React.createElement(ReopenShortcut));

    const event = new KeyboardEvent('keydown', {
      key: 'T',
      shiftKey: true,
      metaKey: true,
      altKey: false,
      repeat: false,
      bubbles: true,
    });
    const preventDefaultSpy = vi.spyOn(event, 'preventDefault');

    document.dispatchEvent(event);

    expect(mockReopenLastClosed).toHaveBeenCalled();
    expect(preventDefaultSpy).not.toHaveBeenCalled();
  });

  it('RED: form-element focus → no call', async () => {
    mockRingSize.mockReturnValue(1);

    // Create an input element, focus it, dispatch from it
    const input = document.createElement('input');
    document.body.appendChild(input);
    input.focus();

    const { ReopenShortcut } = await import(
      '@/custom/components/tabs/ReopenShortcut'
    );
    const React = await import('react');
    const { render } = await import('@testing-library/react');
    render(React.createElement(ReopenShortcut));

    const event = new KeyboardEvent('keydown', {
      key: 'T',
      shiftKey: true,
      metaKey: true,
      altKey: false,
      repeat: false,
      bubbles: true,
    });
    Object.defineProperty(event, 'target', { value: input });

    document.dispatchEvent(event);

    expect(mockReopenLastClosed).not.toHaveBeenCalled();
    document.body.removeChild(input);
  });

  it('e.repeat === true → no call', async () => {
    mockRingSize.mockReturnValue(1);

    const { ReopenShortcut } = await import(
      '@/custom/components/tabs/ReopenShortcut'
    );
    const React = await import('react');
    const { render } = await import('@testing-library/react');
    render(React.createElement(ReopenShortcut));

    const event = new KeyboardEvent('keydown', {
      key: 'T',
      shiftKey: true,
      metaKey: true,
      altKey: false,
      repeat: true, // held key
      bubbles: true,
    });

    document.dispatchEvent(event);

    expect(mockReopenLastClosed).not.toHaveBeenCalled();
  });

  it('(meta|ctrl)+shift+T+alt → no call', async () => {
    mockRingSize.mockReturnValue(1);

    const { ReopenShortcut } = await import(
      '@/custom/components/tabs/ReopenShortcut'
    );
    const React = await import('react');
    const { render } = await import('@testing-library/react');
    render(React.createElement(ReopenShortcut));

    const event = new KeyboardEvent('keydown', {
      key: 'T',
      shiftKey: true,
      metaKey: true,
      altKey: true, // alt is pressed
      repeat: false,
      bubbles: true,
    });

    document.dispatchEvent(event);

    expect(mockReopenLastClosed).not.toHaveBeenCalled();
  });

  it('bare T → no call', async () => {
    mockRingSize.mockReturnValue(1);

    const { ReopenShortcut } = await import(
      '@/custom/components/tabs/ReopenShortcut'
    );
    const React = await import('react');
    const { render } = await import('@testing-library/react');
    render(React.createElement(ReopenShortcut));

    const event = new KeyboardEvent('keydown', {
      key: 'T',
      shiftKey: false,
      metaKey: false,
      ctrlKey: false,
      altKey: false,
      repeat: false,
      bubbles: true,
    });

    document.dispatchEvent(event);

    expect(mockReopenLastClosed).not.toHaveBeenCalled();
  });
});
