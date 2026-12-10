/**
 * jsdom has no layout engine: these helpers stand in for the two browser
 * facts the compact console reads — the viewport (matchMedia) and the frame
 * width (clientWidth + ResizeObserver).
 */

export function setViewport(width: number): void {
  const matches = (query: string) => {
    const m = /max-width:\s*([\d.]+)px/.exec(query);
    return m ? width <= Number(m[1]) : false;
  };
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: (query: string) => ({
      media: query,
      matches: matches(query),
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
  });
}

let frameWidth = 0;

/** Width reported for every element, and delivered to ResizeObserver callbacks. */
export function setFrameWidth(width: number): void {
  frameWidth = width;
}

export function installLayoutStubs(): void {
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
    configurable: true,
    get: () => frameWidth,
  });
  class StubResizeObserver {
    constructor(private cb: () => void) {}
    observe() {
      this.cb();
    }
    disconnect() {}
    unobserve() {}
  }
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = StubResizeObserver;
}

export function clearPrefs(): void {
  window.localStorage.clear();
}
