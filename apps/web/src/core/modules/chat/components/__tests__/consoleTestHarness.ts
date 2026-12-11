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
  // Node 25+ exposes a broken localStorage unless --localstorage-file is set,
  // and jsdom then skips installing its own. Give the tests a memory one.
  if (typeof window.localStorage?.clear !== 'function') {
    const store = new Map<string, string>();
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: {
        getItem: (key: string) => (store.has(key) ? store.get(key)! : null),
        setItem: (key: string, value: string) => {
          store.set(key, String(value));
        },
        removeItem: (key: string) => {
          store.delete(key);
        },
        clear: () => {
          store.clear();
        },
        key: (index: number) => [...store.keys()][index] ?? null,
        get length() {
          return store.size;
        },
      },
    });
  }
  window.localStorage.clear();
}
