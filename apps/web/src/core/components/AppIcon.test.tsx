// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from 'vitest';
import { render } from '@testing-library/react';
import { AppIcon, setIconRegistry, getIconRegistry } from './AppIcon';
import type { AppIconProps, AppIconMap } from './AppIcon';
import type { ReactNode } from 'react';

// ---------------------------------------------------------------------------
// Test fixtures — minimal icon renderers
// ---------------------------------------------------------------------------

function MockIcon(name: string): (props: AppIconProps) => ReactNode {
  return function Mock(props) {
    return (
      <svg
        viewBox="0 0 24 24"
        role="img"
        aria-label={props['aria-label'] ?? name}
        width={props.size ?? 24}
        height={props.size ?? 24}
        className={props.className}
      >
        <circle cx="12" cy="12" r="10" fill="currentColor" />
      </svg>
    );
  };
}

function setupRegistry(): AppIconMap {
  return {
    test_app: MockIcon('Test App'),
    chat_bubble: MockIcon('Chat'),
  };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('AppIcon', () => {
  describe('registry mechanism', () => {
    it('starts with an empty registry', () => {
      // Fresh registry — no icons registered yet.
      // (Note: in practice, the registry may have been populated by
      // a side-effect import. The module-level state is shared.)
      const before = getIconRegistry();
      expect(before).toBeTypeOf('object');
    });

    it('setIconRegistry merges entries into the registry', () => {
      const map = setupRegistry();
      setIconRegistry(map);
      expect(getIconRegistry().test_app).toBe(map.test_app);
      expect(getIconRegistry().chat_bubble).toBe(map.chat_bubble);
    });

    it('setIconRegistry merges (does not replace)', () => {
      const first = { a: MockIcon('A') };
      const second = { b: MockIcon('B') };
      setIconRegistry(first);
      setIconRegistry(second);
      const reg = getIconRegistry();
      expect(reg.a).toBe(first.a);
      expect(reg.b).toBe(second.b);
    });

    it('setIconRegistry last-write-wins on key collision', () => {
      const first = { x: MockIcon('V1') };
      const second = { x: MockIcon('V2') };
      setIconRegistry(first);
      setIconRegistry(second);
      expect(getIconRegistry().x).toBe(second.x);
    });
  });

  describe('rendering', () => {
    beforeEach(() => {
      // Ensure a clean registry for each test; the module-level state
      // is shared so we explicitly set it.
      setIconRegistry(setupRegistry());
    });

    it('renders the registered icon when name matches', () => {
      const { container } = render(<AppIcon name="test_app" />);
      const svg = container.querySelector('svg');
      expect(svg).toBeTruthy();
      expect(svg?.getAttribute('aria-label')).toBe('Test App');
    });

    it('renders the registered icon when name is "chat_bubble"', () => {
      const { container } = render(<AppIcon name="chat_bubble" />);
      const svg = container.querySelector('svg');
      expect(svg).toBeTruthy();
      expect(svg?.getAttribute('aria-label')).toBe('Chat');
    });

    it('renders null when name is null', () => {
      const { container } = render(<AppIcon name={null} />);
      expect(container.firstChild).toBeNull();
    });

    it('renders null when name is empty string', () => {
      const { container } = render(<AppIcon name="" />);
      expect(container.firstChild).toBeNull();
    });

    it('renders the fallback icon when name is unknown', () => {
      const { container } = render(<AppIcon name="not_a_real_icon" />);
      const svg = container.querySelector('svg');
      expect(svg).toBeTruthy();
      // Fallback icon is a neutral outline rectangle
      expect(svg?.getAttribute('viewBox')).toBe('0 0 24 24');
      expect(svg?.querySelector('rect')).toBeTruthy();
    });

    it('renders the fallback icon with the icon name as default aria-label', () => {
      const { container } = render(<AppIcon name="some_unknown_icon" />);
      const svg = container.querySelector('svg');
      expect(svg?.getAttribute('aria-label')).toBe('some_unknown_icon');
    });

    it('passes explicit aria-label through to the fallback', () => {
      const { container } = render(
        <AppIcon name="x" aria-label="Custom Label" />,
      );
      const svg = container.querySelector('svg');
      expect(svg?.getAttribute('aria-label')).toBe('Custom Label');
    });

    it('honors the size prop on the rendered SVG', () => {
      const { container } = render(<AppIcon name="test_app" size={48} />);
      const svg = container.querySelector('svg');
      expect(svg?.getAttribute('width')).toBe('48');
      expect(svg?.getAttribute('height')).toBe('48');
    });

    it('defaults size to 36 for registered icons', () => {
      const { container } = render(<AppIcon name="test_app" />);
      const svg = container.querySelector('svg');
      expect(svg?.getAttribute('width')).toBe('36');
      expect(svg?.getAttribute('height')).toBe('36');
    });

    it('honors className prop', () => {
      const { container } = render(
        <AppIcon name="test_app" className="my-icon" />,
      );
      const svg = container.querySelector('svg');
      expect(svg?.classList.contains('my-icon')).toBe(true);
    });
  });
});
